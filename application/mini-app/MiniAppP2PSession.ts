import { PeerConnection } from '../../services/play/hh/PeerConnection';
import { SignalingClient } from '../../services/play/hh/SignalingClient';
import type { IIceServer } from '../../infrastructure/config/schemas/PlayConfigSchema';

export const MINI_APP_SIGNALING_URL = 'wss://api.weiqi.lol/ws/signal';

export type MiniAppP2PRole = 'host' | 'guest';
export type MiniAppP2PState = 'connecting' | 'signaling' | 'peer-connecting' | 'authenticating' | 'reconnecting' | 'connected' | 'disconnected' | 'error';

export interface MiniAppP2PFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  blob: Blob;
}

export interface MiniAppP2POptions {
  role: MiniAppP2PRole;
  roomId: string;
  secret: string;
  signalingUrl?: string;
  iceServers?: IIceServer[];
  maxFileSize?: number;
}

export type MiniAppP2PSessionEvent =
  | { type: 'state'; state: MiniAppP2PState; message?: string }
  | { type: 'message'; text: string; receivedAt: number }
  | { type: 'file'; file: MiniAppP2PFile }
  | { type: 'file-progress'; id: string; direction: 'send' | 'receive'; transferred: number; total: number }
  | { type: 'file-transfer'; id: string; direction: 'send' | 'receive'; status: 'started' | 'completed' | 'cancelled'; message?: string }
  | { type: 'error'; message: string };

type EventListener = (event: MiniAppP2PSessionEvent) => void;

interface IncomingFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  chunks: ArrayBuffer[];
  received: number;
  lastProgressAt: number;
}

/**
 * 对等小程序会话。只复用信令与 PeerConnection 底层能力，
 * 不依赖 TunnelServer/TunnelClient，也不改变远程协助或真人对弈协议。
 */
export class MiniAppP2PSession {
  private readonly signaling: SignalingClient;
  private peer: PeerConnection | null = null;
  private readonly listeners = new Set<EventListener>();
  private state: MiniAppP2PState = 'connecting';
  private authenticated = false;
  private disposed = false;
  private closingPeer = false;
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private iceRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private peerRecoveryInFlight = false;
  private peerGeneration = 0;
  private remoteClientId: string | null = null;
  private remoteConnectionId: string | null = null;
  private readonly clientId = crypto.randomUUID();
  private incomingFile: IncomingFile | null = null;
  private outgoingFile: { id: string; peer: PeerConnection; abortController: AbortController } | null = null;
  private forcePeerReplacement = false;
  private turnCredentials: { urls: string; username: string; credential: string } | null = null;
  private remoteDescriptionReady = false;
  private readonly pendingIceCandidates: RTCIceCandidateInit[] = [];
  private readonly maxFileSize: number;
  private readonly lastLoggedTransferBytes = new Map<string, number>();

  private logP2P(event: string, details: Record<string, unknown> = {}): void {
    // 仅记录诊断元数据；不输出房间号、文件名、文件内容或认证信息。
    console.info('[MiniAppP2P]', new Date().toISOString(), event, {
      role: this.options.role,
      state: this.state,
      peerState: this.peer?.connectionState ?? 'none',
      dataChannelOpen: this.peer?.isDataChannelOpen ?? false,
      bufferedAmount: this.peer?.bufferedAmount ?? 0,
      ...details,
    });
  }

  constructor(private readonly options: MiniAppP2POptions) {
    if (!options.roomId.trim() || options.roomId.length > 64) throw new Error('房间号无效');
    if (!options.secret || options.secret.length < 4 || options.secret.length > 128) throw new Error('连接密码长度必须为 4 到 128 个字符');
    this.maxFileSize = options.maxFileSize ?? 50 * 1024 * 1024;
    this.signaling = new SignalingClient({
      url: options.signalingUrl ?? MINI_APP_SIGNALING_URL,
      clientId: this.clientId,
      reconnectInterval: 3000,
      maxReconnectAttempts: 20,
    });
  }

  get connectionState(): MiniAppP2PState {
    return this.state;
  }

  on(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async connect(): Promise<void> {
    this.assertActive();
    this.setState('connecting');
    this.signaling.setCallbacks({
      onConnect: (isReconnect = false) => {
        this.logP2P('signaling.connected', { isReconnect });
        if (isReconnect) {
          this.beginRecovery('信令已恢复，正在确认 P2P 会话');
          // 重连时不重新 create 房间；服务端会根据稳定 clientId 恢复房间成员身份。
          return;
        }
        this.setState('signaling');
        if (this.options.role === 'host') this.signaling.send({ type: 'create' });
      },
      onDisconnect: () => {
        this.logP2P('signaling.disconnected', { disposed: this.disposed });
        if (!this.disposed) this.beginRecovery('信令连接暂时中断，正在尝试恢复');
      },
      onTurnCredentials: (credentials) => {
        this.turnCredentials = credentials;
        this.peer?.addIceServers([credentials]);
      },
      onError: (error) => this.emit({ type: 'error', message: error.message }),
      onMessage: (message) => {
        this.logP2P('signaling.message', { messageType: message.type });
        void this.handleSignaling(message);
      },
    });
    await this.signaling.connect(this.options.roomId);
  }

  sendMessage(text: string): void {
    this.assertConnected();
    if (typeof text !== 'string' || !text.trim() || text.length > 10_000) throw new Error('消息不能为空且不能超过 10000 个字符');
    this.sendControl({ type: 'message', text, sentAt: Date.now() });
  }

  async sendFile(file: Blob, name: string): Promise<void> {
    if (!(file instanceof Blob) || file.size <= 0 || file.size > this.maxFileSize) {
      throw new Error('文件为空或超过 ' + Math.floor(this.maxFileSize / (1024 * 1024)) + ' MB 限制');
    }
    this.assertConnected();
    if (this.outgoingFile) throw new Error('当前已有文件正在发送，请稍后再试');
    const safeName = this.safeFileName(name);
    const id = crypto.randomUUID();
    const peer = this.peer!;
    const transfer = { id, peer, abortController: new AbortController() };
    this.outgoingFile = transfer;
    const chunkSize = 16 * 1024;
    this.logP2P('file.send.start', { transferId: id.slice(0, 8), fileSize: file.size, chunkSize });
    let transferred = 0;
    let lastProgressAt = 0;
    this.emit({ type: 'file-transfer', id, direction: 'send', status: 'started' });
    try {
      peer.sendRaw(JSON.stringify({ type: 'file-start', id, name: safeName, mimeType: file.type || 'application/octet-stream', size: file.size }));
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        this.assertFileTransferActive(transfer);
        if (peer.bufferedAmount >= 64 * 1024) {
          const beforeWait = peer.bufferedAmount;
          this.logP2P('file.send.backpressure.wait', { transferId: id.slice(0, 8), offset, bufferedAmount: beforeWait });
          await peer.waitForBufferedAmountLow(16 * 1024, transfer.abortController.signal);
          this.logP2P('file.send.backpressure.resolved', { transferId: id.slice(0, 8), offset });
        }
        this.assertFileTransferActive(transfer);
        const chunk = await file.slice(offset, Math.min(offset + chunkSize, file.size)).arrayBuffer();
        this.assertFileTransferActive(transfer);
        peer.sendRaw(chunk);
        transferred += chunk.byteLength;
        const now = Date.now();
        if (now - lastProgressAt >= 100 || transferred === file.size) {
          lastProgressAt = now;
          this.emit({ type: 'file-progress', id, direction: 'send', transferred, total: file.size });
          if (transferred === file.size || transferred - (this.lastLoggedTransferBytes.get(id) ?? 0) >= 1024 * 1024) {
            this.lastLoggedTransferBytes.set(id, transferred);
            this.logP2P('file.send.progress', { transferId: id.slice(0, 8), transferred, total: file.size });
          }
        }
      }
      this.assertFileTransferActive(transfer);
      peer.sendRaw(JSON.stringify({ type: 'file-end', id }));
      this.logP2P('file.send.completed', { transferId: id.slice(0, 8), transferred, total: file.size });
      this.emit({ type: 'file-transfer', id, direction: 'send', status: 'completed' });
    } catch (error) {
      if (this.peer === peer && this.authenticated && peer.isDataChannelOpen) {
        try { peer.sendRaw(JSON.stringify({ type: 'file-cancel', id })); } catch { /* 通道关闭时无法通知接收端 */ }
      }
      const message = error instanceof Error ? error.message : String(error);
      this.logP2P('file.send.failed', { transferId: id.slice(0, 8), transferred, total: file.size, error: message });
      if (this.peer === peer && (peer.connectionState !== 'connected' || !peer.isDataChannelOpen
        || message === '文件发送流控等待超时')) {
        this.requestPeerRecovery('文件传输中断，正在重建 P2P 连接', true);
      }
      this.emit({ type: 'file-transfer', id, direction: 'send', status: 'cancelled', message });
      throw error;
    } finally {
      if (this.outgoingFile === transfer) this.outgoingFile = null;
      this.lastLoggedTransferBytes.delete(id);
    }
  }

  disconnect(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearRecovery();
    this.remoteClientId = null;
    this.remoteConnectionId = null;
    this.signaling.send({ type: 'leave' });
    if (this.authTimer) clearTimeout(this.authTimer);
    this.authTimer = null;
    this.closePeer('session.disconnect');
    this.signaling.disconnect();
    this.setState('disconnected');
    this.listeners.clear();
  }

  private async handleSignaling(message: { type: string; [key: string]: unknown }): Promise<void> {
    if (this.disposed) return;
    const senderClientId = message['senderClientId'];
    const senderConnectionId = message['senderConnectionId'];
    if (typeof senderClientId === 'string' && senderClientId !== this.clientId
      && typeof senderConnectionId === 'string') {
      this.remoteClientId = senderClientId;
      this.remoteConnectionId = senderConnectionId;
    }
    switch (message.type) {
      case 'ready':
        if (this.options.role === 'host') {
          this.signaling.send({ type: 'room-info', name: 'miniapp-p2p', color: 'black', handicap: 0, timeLimit: 0 });
        }
        break;
      case 'room-info':
        if (this.options.role === 'guest') this.signaling.send({ type: 'join-confirm', name: 'miniapp-p2p' });
        break;
      case 'join-confirm':
        if (this.options.role === 'host') {
          if (!this.forcePeerReplacement && this.peer?.isDataChannelOpen && this.peer.connectionState === 'connected' && this.authenticated) {
            this.clearRecovery();
            this.signaling.send({ type: 'resume-confirm' });
            this.setState('connected');
          } else {
            await this.createOffer();
          }
        }
        break;
      case 'offer':
        if (this.options.role === 'guest') {
          await this.acceptOffer(
            message['data'] as RTCSessionDescriptionInit,
            message['iceRestart'] === true,
          );
        }
        break;
      case 'restart-request':
        if (this.options.role === 'host') {
          this.requestPeerRecovery('对端请求恢复 P2P 连接', message['forceReset'] === true);
        }
        break;
      case 'resume-confirm':
        if (this.options.role === 'guest' && this.forcePeerReplacement) {
          this.signaling.send({ type: 'restart-request', forceReset: true });
        } else if (this.options.role === 'guest' && this.authenticated
          && this.peer?.isDataChannelOpen && this.peer.connectionState === 'connected') {
          this.clearRecovery();
          this.setState('connected');
        }
        break;
      case 'answer':
        await this.peer?.handleAnswer(message['data'] as RTCSessionDescriptionInit);
        this.remoteDescriptionReady = true;
        await this.flushIceCandidates();
        break;
      case 'ice': {
        const candidate = message['data'] as RTCIceCandidateInit;
        if (!this.peer || !this.remoteDescriptionReady) this.pendingIceCandidates.push(candidate);
        else await this.peer.addIceCandidate(candidate);
        break;
      }
      case 'disconnected': {
        const departedClientId = message['clientId'];
        const departedConnectionId = message['connectionId'];
        if (typeof departedClientId !== 'string' || departedClientId !== this.remoteClientId
          || typeof departedConnectionId !== 'string' || departedConnectionId !== this.remoteConnectionId) {
          this.logP2P('signaling.disconnected.ignored', {
            departedClientId: typeof departedClientId === 'string' ? departedClientId : 'missing',
            departedConnectionId: typeof departedConnectionId === 'string' ? departedConnectionId : 'missing',
            remoteClientKnown: Boolean(this.remoteClientId),
            remoteConnectionKnown: Boolean(this.remoteConnectionId),
          });
          break;
        }
        this.resetPeer('对方已断开', 'signaling.disconnected-message');
        break;
      }
    }
  }

  private async createOffer(): Promise<void> {
    this.closePeer('createOffer.replaceExistingPeer');
    this.setState(this.recoveryTimer ? 'reconnecting' : 'peer-connecting',
      this.recoveryTimer ? '正在重新建立 P2P 连接' : undefined);
    this.peer = this.createPeer();
    const offer = await this.peer.createOffer();
    this.signaling.send({ type: 'offer', data: offer });
  }

  private async acceptOffer(offer: RTCSessionDescriptionInit, iceRestart = false): Promise<void> {
    if (!iceRestart || !this.peer) {
      this.closePeer('acceptOffer.replaceExistingPeer');
      this.setState(this.recoveryTimer ? 'reconnecting' : 'peer-connecting',
        this.recoveryTimer ? '正在重新建立 P2P 连接' : undefined);
      this.peer = this.createPeer();
    }
    const answer = await this.peer!.handleOffer(offer);
    this.remoteDescriptionReady = true;
    await this.flushIceCandidates();
    this.signaling.send({ type: 'answer', data: answer, ...(iceRestart ? { iceRestart: true } : {}) });
  }

  private async restartPeerConnection(): Promise<void> {
    if (this.disposed || this.options.role !== 'host' || !this.signaling.isConnected) return;
    const peer = this.peer;
    if (this.forcePeerReplacement) {
      await this.createOffer();
      return;
    }
    if (peer && peer.connectionState !== 'closed' && peer.isDataChannelOpen) {
      try {
        const offer = await peer.createIceRestartOffer();
        if (this.forcePeerReplacement) {
          await this.createOffer();
          return;
        }
        this.signaling.send({ type: 'offer', data: offer, iceRestart: true });
        this.beginRecovery('正在恢复 P2P 网络连接');
        return;
      } catch {
        // ICE restart 不可用时退回完整 PeerConnection 重建。
      }
    }
    await this.createOffer();
  }

  private requestPeerRecovery(message: string, forceNewPeer = false): void {
    if (forceNewPeer || this.outgoingFile || this.incomingFile) this.forcePeerReplacement = true;
    this.logP2P('peer.recovery.requested', {
      message, forceNewPeer, sendingFile: Boolean(this.outgoingFile),
      receivingFile: Boolean(this.incomingFile), peerRecoveryInFlight: this.peerRecoveryInFlight,
    });
    this.cancelOutgoingFile();
    this.cancelIncomingFile('连接中断，文件接收已取消');
    this.beginRecovery(message);
    if (!this.signaling.isConnected || this.peerRecoveryInFlight) return;
    this.peerRecoveryInFlight = true;
    if (this.options.role === 'host') {
      void this.restartPeerConnection().catch((error) => {
        this.peerRecoveryInFlight = false;
        this.emit({ type: 'error', message: error instanceof Error ? error.message : 'P2P 恢复失败' });
      });
    } else {
      this.signaling.send({
        type: 'restart-request',
        ...(this.forcePeerReplacement ? { forceReset: true } : {}),
      });
    }
  }

  private beginRecovery(message: string): void {
    if (this.disposed) return;
    if (!this.recoveryTimer) {
      this.recoveryTimer = setTimeout(() => {
        this.recoveryTimer = null;
        if (!this.disposed && !['connected', 'disconnected', 'error'].includes(this.state)) {
          this.resetPeer('连接恢复超时，请重新加入房间', 'recovery.timeout');
        }
      }, 60_000);
    }
    this.setState('reconnecting', message);
  }

  private clearRecovery(): void {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    if (this.iceRecoveryTimer) clearTimeout(this.iceRecoveryTimer);
    this.recoveryTimer = null;
    this.iceRecoveryTimer = null;
    this.peerRecoveryInFlight = false;
  }

  private createPeer(): PeerConnection {
    const servers = [...(this.options.iceServers ?? [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ])];
    if (this.turnCredentials) servers.push(this.turnCredentials);
    const peer = new PeerConnection({ iceServers: servers, dataChannelLabel: 'miniapp-p2p' });
    const peerGeneration = ++this.peerGeneration;
    this.logP2P('peer.created', { peerGeneration });
    peer.setCallbacks({
      onOpen: () => {
        if (this.disposed || this.peer !== peer) return;
        this.setState(this.recoveryTimer ? 'reconnecting' : 'authenticating',
          this.recoveryTimer ? '正在重新认证 P2P 连接' : undefined);
        if (this.options.role === 'guest') this.sendControl({ type: 'auth', secret: this.options.secret });
        this.authTimer = setTimeout(() => {
          if (!this.authenticated && !this.disposed) this.fail('连接认证超时');
        }, 15_000);
      },
      onRawData: (data) => { if (!this.disposed && this.peer === peer) this.handleRawData(data); },
      onIceCandidate: (candidate) => { if (!this.disposed && this.peer === peer) this.signaling.send({ type: 'ice', data: candidate }); },
      onDataChannelCreated: (details) => this.logP2P('datachannel.created', { peerGeneration, peerIsCurrent: this.peer === peer, ...details }),
      onDataChannelClosing: (reason, details) => this.logP2P('datachannel.close.requested', {
        peerGeneration, peerIsCurrent: this.peer === peer, reason, ...details,
      }),
      onClose: () => {
        this.logP2P('datachannel.close', { peerGeneration, peerIsCurrent: this.peer === peer });
        if (!this.disposed && !this.closingPeer && this.peer === peer) {
          this.requestPeerRecovery('P2P 数据通道中断，正在重建连接');
        }
      },
      onConnectionStateChange: (connectionState) => {
        this.logP2P('peer.connectionState', { connectionState, peerIsCurrent: this.peer === peer });
        if (this.disposed || this.closingPeer || this.peer !== peer) return;
        if (connectionState === 'connected') {
          if (this.iceRecoveryTimer) clearTimeout(this.iceRecoveryTimer);
          this.iceRecoveryTimer = null;
          if (this.authenticated) {
            this.clearRecovery();
            this.setState('connected');
          }
          return;
        }
        if (connectionState === 'disconnected') {
          if (this.outgoingFile || this.incomingFile) {
            this.requestPeerRecovery('文件传输中连接中断，正在重建 P2P 连接', true);
            return;
          }
          this.beginRecovery('网络暂时中断，等待恢复');
          if (this.iceRecoveryTimer) clearTimeout(this.iceRecoveryTimer);
          this.iceRecoveryTimer = setTimeout(() => {
            this.iceRecoveryTimer = null;
            if (!this.disposed && this.peer === peer && peer.connectionState === 'disconnected') {
              this.requestPeerRecovery('网络未恢复，正在尝试 ICE 重启');
            }
          }, 20_000);
          return;
        }
        if (connectionState === 'failed') {
          this.requestPeerRecovery('P2P 网络协商失败，正在尝试恢复');
          return;
        }
        if (connectionState === 'closed') {
          this.requestPeerRecovery('P2P 连接已关闭，正在尝试重建');
        }
      },
      onError: (error, details) => {
        this.logP2P('datachannel.error', {
          peerGeneration, peerIsCurrent: this.peer === peer, error: error.message,
          errorName: error.name, ...details,
        });
        if (!this.disposed && this.peer === peer) this.requestPeerRecovery('P2P 数据通道异常，正在尝试恢复');
      },
      onIceConnectionStateChange: (iceState) => this.logP2P('peer.iceConnectionState', { iceState }),
      onIceGatheringStateChange: (iceState) => this.logP2P('peer.iceGatheringState', { iceState }),
      onSignalingStateChange: (signalingState) => this.logP2P('peer.signalingState', { signalingState }),
      onDataChannelStateChange: (channelState, details) => this.logP2P('datachannel.state', {
        peerGeneration, peerIsCurrent: this.peer === peer, channelState, ...details,
      }),
    });
    return peer;
  }

  private handleRawData(data: string | ArrayBuffer | Blob): void {
    if (typeof data !== 'string') {
      void this.handleBinary(data);
      return;
    }
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(data);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      message = parsed as Record<string, unknown>;
    } catch { return; }
    if (message['type'] === 'auth') {
      if (this.options.role !== 'host' || message['secret'] !== this.options.secret) {
        this.sendControl({ type: 'auth-fail' });
        this.fail('连接密码错误');
        return;
      }
      this.authenticated = true;
      if (this.authTimer) clearTimeout(this.authTimer);
      this.clearRecovery();
      this.sendControl({ type: 'auth-ok' });
      this.setState('connected');
      return;
    }
    if (message['type'] === 'auth-ok' && this.options.role === 'guest') {
      this.authenticated = true;
      if (this.authTimer) clearTimeout(this.authTimer);
      this.clearRecovery();
      this.setState('connected');
      return;
    }
    if (message['type'] === 'auth-fail') {
      this.fail('连接密码错误');
      return;
    }
    if (!this.authenticated) return;
    if (message['type'] === 'message' && typeof message['text'] === 'string') {
      if (message['text'].length > 10_000) { this.fail('收到的消息超过长度限制'); return; }
      this.emit({ type: 'message', text: message['text'], receivedAt: Date.now() });
    } else if (message['type'] === 'file-start') {
      this.startIncomingFile(message);
    } else if (message['type'] === 'file-end') {
      this.finishIncomingFile(message['id']);
    } else if (message['type'] === 'file-cancel') {
      if (this.incomingFile?.id === message['id']) this.cancelIncomingFile('对方取消了文件发送');
    }
  }

  private async handleBinary(data: ArrayBuffer | Blob): Promise<void> {
    const file = this.incomingFile;
    if (!file || !this.authenticated) return;
    const chunk = data instanceof Blob ? await data.arrayBuffer() : data;
    if (this.incomingFile !== file || !this.authenticated) return;
    if (chunk.byteLength > 16 * 1024) {
      this.logP2P('file.receive.invalid_chunk', {
        transferId: file.id.slice(0, 8), chunkBytes: chunk.byteLength, maxChunkBytes: 16 * 1024,
        received: file.received, expected: file.size,
      });
      this.fail('收到的文件分片超过限制');
      return;
    }
    file.chunks.push(chunk);
    file.received += chunk.byteLength;
    if (file.received > file.size) {
      this.logP2P('file.receive.overflow', {
        transferId: file.id.slice(0, 8), received: file.received, expected: file.size,
        chunkBytes: chunk.byteLength,
      });
      this.fail('接收文件大小异常');
      return;
    }
    const now = Date.now();
    if (now - file.lastProgressAt >= 100 || file.received === file.size) {
      file.lastProgressAt = now;
      this.emit({ type: 'file-progress', id: file.id, direction: 'receive', transferred: file.received, total: file.size });
    }
  }

  private startIncomingFile(message: Record<string, unknown>): void {
    const { id, name, mimeType, size } = message;
    if (this.incomingFile || typeof id !== 'string' || id.length > 64 || typeof name !== 'string'
      || typeof mimeType !== 'string' || mimeType.length > 128 || typeof size !== 'number'
      || !Number.isSafeInteger(size) || size <= 0 || size > this.maxFileSize) {
      this.fail('收到无效或超限文件');
      return;
    }
    let safeName: string;
    try { safeName = this.safeFileName(name); } catch { this.fail('收到无效文件名'); return; }
    this.incomingFile = { id, name: safeName, mimeType, size, chunks: [], received: 0, lastProgressAt: 0 };
    this.logP2P('file.receive.start', { transferId: id.slice(0, 8), fileSize: size });
    this.emit({ type: 'file-transfer', id, direction: 'receive', status: 'started' });
  }

  private finishIncomingFile(id: unknown): void {
    const file = this.incomingFile;
    if (!file || file.id !== id || file.received !== file.size) {
      this.logP2P('file.receive.incomplete', {
        transferId: typeof id === 'string' ? id.slice(0, 8) : undefined,
        activeTransferId: file?.id.slice(0, 8), received: file?.received, expected: file?.size,
        endIdMatches: Boolean(file && file.id === id),
      });
      this.fail('文件传输不完整');
      return;
    }
    this.incomingFile = null;
    this.logP2P('file.receive.completed', { transferId: file.id.slice(0, 8), received: file.received, expected: file.size });
    this.emit({ type: 'file-transfer', id: file.id, direction: 'receive', status: 'completed' });
    this.emit({
      type: 'file',
      file: { id: file.id, name: file.name, mimeType: file.mimeType, size: file.size, blob: new Blob(file.chunks, { type: file.mimeType }) },
    });
  }

  private cancelIncomingFile(message: string): void {
    const file = this.incomingFile;
    if (!file) return;
    this.incomingFile = null;
    this.emit({ type: 'file-transfer', id: file.id, direction: 'receive', status: 'cancelled', message });
  }

  private async flushIceCandidates(): Promise<void> {
    if (!this.peer || !this.remoteDescriptionReady) return;
    while (this.pendingIceCandidates.length) {
      const candidate = this.pendingIceCandidates.shift();
      if (candidate) await this.peer.addIceCandidate(candidate);
    }
  }

  private assertFileTransferActive(transfer: { peer: PeerConnection; abortController: AbortController }): void {
    if (transfer.abortController.signal.aborted || this.peer !== transfer.peer
      || !this.authenticated || !transfer.peer.isDataChannelOpen
      || transfer.peer.connectionState !== 'connected') {
      throw new Error('连接中断，文件传输已取消');
    }
  }

  private cancelOutgoingFile(): void {
    this.outgoingFile?.abortController.abort();
  }

  private sendControl(message: Record<string, unknown>): void {
    this.peer?.sendRaw(JSON.stringify(message));
  }

  private assertConnected(): void {
    this.assertActive();
    if (!this.authenticated || !this.peer || !this.peer.isDataChannelOpen || this.peer.connectionState !== 'connected') {
      throw new Error('P2P 尚未连接或认证');
    }
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('P2P 会话已关闭');
  }

  private setState(state: MiniAppP2PState, message?: string): void {
    const previousState = this.state;
    this.state = state;
    this.logP2P('session.state', { previousState, nextState: state, message });
    this.emit({ type: 'state', state, ...(message ? { message } : {}) });
  }

  private resetPeer(message: string, source: string): void {
    this.logP2P('peer.reset', { message, source });
    this.clearRecovery();
    this.remoteClientId = null;
    this.remoteConnectionId = null;
    this.closePeer(`resetPeer: ${message}`);
    this.authenticated = false;
    if (this.signaling.isConnected) this.signaling.send({ type: 'leave' });
    this.signaling.disconnect();
    if (!this.disposed) this.setState('disconnected', message);
  }

  private closePeer(reason: string): void {
    const peer = this.peer;
    this.logP2P('peer.close.requested', {
      reason, peerGeneration: this.peerGeneration, hadPeer: Boolean(peer),
      closingPeerState: peer?.connectionState ?? 'none',
      closingDataChannelOpen: peer?.isDataChannelOpen ?? false,
      closingBufferedAmount: peer?.bufferedAmount ?? 0,
    });
    this.peer = null;
    this.closingPeer = true;
    peer?.close(reason);
    this.closingPeer = false;
    if (this.authTimer) clearTimeout(this.authTimer);
    this.authTimer = null;
    if (this.iceRecoveryTimer) clearTimeout(this.iceRecoveryTimer);
    this.iceRecoveryTimer = null;
    this.cancelOutgoingFile();
    this.cancelIncomingFile('连接中断，文件接收已取消');
    this.forcePeerReplacement = false;
    this.authenticated = false;
    this.remoteDescriptionReady = false;
    this.pendingIceCandidates.length = 0;
  }

  private fail(message: string): void {
    this.logP2P('session.fail', {
      message, incomingTransferId: this.incomingFile?.id.slice(0, 8),
      incomingReceived: this.incomingFile?.received, incomingExpected: this.incomingFile?.size,
      outgoingTransferId: this.outgoingFile?.id.slice(0, 8),
    });
    this.clearRecovery();
    this.emit({ type: 'error', message });
    this.setState('error', message);
    this.closePeer(`fail: ${message}`);
  }

  private emit(event: MiniAppP2PSessionEvent): void {
    for (const listener of this.listeners) { try { listener(event); } catch { /* 事件订阅者不能中断 P2P 传输 */ } }
  }

  private safeFileName(name: string): string {
    const value = name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120);
    if (!value || value === '.' || value === '..') throw new Error('文件名无效');
    return value;
  }
}
