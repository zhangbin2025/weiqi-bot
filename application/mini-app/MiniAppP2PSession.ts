import { PeerConnection } from '../../services/play/hh/PeerConnection';
import { SignalingClient } from '../../services/play/hh/SignalingClient';
import type { IIceServer } from '../../infrastructure/config/schemas/PlayConfigSchema';
import { MiniAppP2PFileTransferManager } from './MiniAppP2PFileTransferManager';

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
  | { type: 'file-transfer'; id: string; direction: 'send' | 'receive'; status: 'started' | 'completed' | 'cancelled' | 'failed' | 'paused' | 'resumed'; message?: string }
  | { type: 'error'; message: string };

type EventListener = (event: MiniAppP2PSessionEvent) => void;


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
  private transferConnectionPaused = false;
  private disposed = false;
  private closingPeer = false;
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private iceRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private peerRecoveryInFlight = false;
  private peerGeneration = 0;
  private remoteClientId: string | null = null;
  private remoteConnectionId: string | null = null;
  /** 逻辑对端身份跨 WebSocket 暂时断线保留，用于区分恢复与全新加入者。 */
  private remotePeerClientId: string | null = null;
  private localConnectionId: string | null = null;
  private readonly clientId = crypto.randomUUID();
  private roleRegistrationResolve: (() => void) | null = null;
  private roleRegistrationReject: ((error: Error) => void) | null = null;
  private roleRegistrationRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private roleRegistrationTimedOut = false;
  private roleRegistered = false;
  private readonly transferConnectionWaiters = new Set<() => void>();
  private readonly fileTransfers: MiniAppP2PFileTransferManager;
  private forcePeerReplacement = false;
  private turnCredentials: { urls: string; username: string; credential: string } | null = null;
  private remoteDescriptionReady = false;
  private readonly pendingIceCandidates: RTCIceCandidateInit[] = [];
  private readonly maxFileSize: number;

  private logP2P(_event: string, _details: Record<string, unknown> = {}): void {
    // 暂停通过 console/prompt 桥接输出；P2P 诊断改走异步专用通道。
  }

  constructor(private readonly options: MiniAppP2POptions) {
    if (!options.roomId.trim() || options.roomId.length > 64) throw new Error('房间号无效');
    if (!options.secret || options.secret.length < 4 || options.secret.length > 128) throw new Error('连接密码长度必须为 4 到 128 个字符');
    this.maxFileSize = options.maxFileSize ?? 100 * 1024 * 1024;
    this.signaling = new SignalingClient({
      url: options.signalingUrl ?? MINI_APP_SIGNALING_URL,
      clientId: this.clientId,
      reconnectInterval: 3000,
      // P2P 房间应持续等待网络恢复；由用户主动 disconnect() 才停止重连。
      maxReconnectAttempts: Number.MAX_SAFE_INTEGER,
    });
    this.fileTransfers = new MiniAppP2PFileTransferManager({
      sendControl: (message) => this.sendControl(message),
      sendBinary: (data) => {
        if (!this.peer || !this.authenticated || !this.peer.isDataChannelOpen) throw new Error('P2P 数据通道不可用');
        this.peer.sendRaw(data);
      },
      waitForConnection: (signal) => this.waitForTransferConnection(signal),
      waitForWritable: (signal) => this.waitForTransferWritable(signal),
      onProgress: (id, direction, transferred, total) => this.emit({ type: 'file-progress', id, direction, transferred, total }),
      onTransfer: (id, direction, status, message) => {
        this.logP2P('file.transfer', { id, direction, status, ...(message ? { message } : {}) });
        this.emit({ type: 'file-transfer', id, direction, status, ...(message ? { message } : {}) });
      },
      onFile: (file) => {
        this.logP2P('file.received', { id: file.id, size: file.size, mimeType: file.mimeType });
        this.emit({ type: 'file', file });
      },
      onError: (error) => {
        this.logP2P('file.error', { message: error.message, name: error.name });
        this.emit({ type: 'error', message: '文件传输异常：' + error.message });
        if (/流控等待超时|数据通道不可用|数据通道已关闭|数据通道发生错误/.test(error.message)) {
          this.requestPeerRecovery('文件传输通道暂时不可用，正在恢复网络连接', false, true);
        }
      },
    }, this.maxFileSize);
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

    let resolveRole!: () => void;
    let rejectRole!: (error: Error) => void;
    const roleRegistration = new Promise<void>((resolve, reject) => {
      resolveRole = resolve;
      rejectRole = reject;
    });
    this.roleRegistrationResolve = resolveRole;
    this.roleRegistrationReject = rejectRole;

    this.signaling.setCallbacks({
      onConnect: (isReconnect = false) => {
        this.logP2P('signaling.connected', { isReconnect });
        if (isReconnect) {
          this.beginRecovery('信令已恢复，正在确认 P2P 会话');
          // 重连时重新声明角色；服务端按稳定 clientId 恢复原有房间席位。
          this.signaling.send({ type: this.options.role === 'host' ? 'create' : 'join' });
          this.scheduleRoleRegistrationRetry();
          return;
        }
        this.setState('signaling');
        this.signaling.send({ type: this.options.role === 'host' ? 'create' : 'join' });
        this.scheduleRoleRegistrationRetry();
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
        void this.handleSignaling(message).catch((error: unknown) => {
          const messageText = error instanceof Error ? error.message : '信令协商失败';
          this.emit({ type: 'error', message: '连接协商异常：' + messageText });
          this.requestPeerRecovery('连接协商异常，正在恢复网络连接', false, true);
        });
      },
    });

    try {
      await this.signaling.connect(this.options.roomId);
    } catch (error) {
      // 首次 WebSocket 建连失败时 SignalingClient 已安排后台重连；
      // 不能把这个暂时错误抛给 Controller，否则它会销毁仍可恢复的会话。
      if (this.disposed) throw error;
      this.roleRegistrationTimedOut = true;
      const message = '信令服务暂时无法连接，仍保留当前页面并在后台持续重试。';
      this.emit({ type: 'error', message });
      this.setState('reconnecting', message);
      this.scheduleRoleRegistrationRetry();
      return;
    }

    let timeout: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      roleRegistration,
      new Promise<void>((resolve) => {
        timeout = setTimeout(() => {
          this.roleRegistrationTimedOut = true;
          if (!this.disposed) {
            const message = '服务器暂未确认房间角色，仍保留当前页面并继续等待恢复。';
            this.emit({ type: 'error', message });
            this.setState('reconnecting', message);
            this.scheduleRoleRegistrationRetry();
          }
          resolve();
        }, 10000);
      }),
    ]);
    if (timeout) clearTimeout(timeout);
  }

  sendMessage(text: string): void {
    this.assertConnected();
    if (typeof text !== 'string' || !text.trim() || text.length > 10_000) throw new Error('消息不能为空且不能超过 10000 个字符');
    this.sendControl({ type: 'message', text, sentAt: Date.now() });
  }

  async sendFile(file: Blob, name: string): Promise<string> {
    this.assertActive();
    if (!(file instanceof Blob) || file.size <= 0 || file.size > this.maxFileSize) {
      throw new Error('文件为空或超过 ' + Math.floor(this.maxFileSize / (1024 * 1024)) + ' MB 限制');
    }
    const safeName = this.safeFileName(name);
    if (this.fileTransfers.hasOutgoingTransfer) throw new Error('当前已有文件正在发送，请稍后再试');
    const transferId = crypto.randomUUID();
    // 文件传输是后台任务：只等待任务被接收，不等待整个文件发送完成。
    void this.fileTransfers.sendFile(file, safeName, transferId).catch(() => undefined);
    return transferId;
  }

  pauseFile(transferId: string): void {
    this.assertActive();
    this.fileTransfers.pause(transferId);
  }

  resumeFile(transferId: string): void {
    this.assertActive();
    this.fileTransfers.resume(transferId);
  }

  cancelFile(transferId: string): void {
    this.assertActive();
    this.fileTransfers.cancel(transferId);
  }

  disconnect(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.transferConnectionPaused = true;
    this.clearRecovery();
    this.clearRoleRegistrationRetry();
    this.remoteClientId = null;
    this.remoteConnectionId = null;
    this.signaling.send({ type: 'leave' });
    this.notifyServerLeave();
    if (this.authTimer) clearTimeout(this.authTimer);
    this.authTimer = null;
    this.fileTransfers.cancelAll();
    this.notifyTransferConnectionReady();
    this.closePeer('session.disconnect');
    this.signaling.disconnect();
    this.setState('disconnected');
    this.listeners.clear();
  }

  private async handleSignaling(message: { type: string; [key: string]: unknown }): Promise<void> {
    if (this.disposed) return;
    const senderClientId = message['senderClientId'];
    const senderConnectionId = message['senderConnectionId'];
    if (message.type === 'connected' && message['clientId'] === this.clientId
      && typeof message['connectionId'] === 'string') {
      this.localConnectionId = message['connectionId'];
      return;
    }
    if (typeof senderClientId === 'string' && senderClientId !== this.clientId
      && typeof senderConnectionId === 'string') {
      if (this.remotePeerClientId && this.remotePeerClientId !== senderClientId) {
        // 新 clientId 代表全新的页面会话，不是原 Session 的网络恢复。
        // 旧发送端已不再持有 Blob/偏移量，双方必须结束旧传输并替换 Peer。
        this.transferConnectionPaused = true;
        this.fileTransfers.cancelAll('对方已重新加入，旧文件传输已结束');
        this.closePeer('remote peer session replaced');
        this.forcePeerReplacement = true;
        this.beginRecovery('对方已重新加入，正在建立新连接');
      }
      this.remotePeerClientId = senderClientId;
      this.remoteClientId = senderClientId;
      this.remoteConnectionId = senderConnectionId;
    }
    switch (message.type) {
      case 'role-accepted':
        this.clearRoleRegistrationRetry();
        this.roleRegistrationTimedOut = false;
        this.roleRegistered = true;
        this.roleRegistrationResolve?.();
        this.roleRegistrationResolve = null;
        this.roleRegistrationReject = null;
        if (this.state === 'reconnecting' && !this.peer) {
          this.clearRecovery();
          this.setState('signaling', '房间已确认，继续等待对方加入');
        }
        break;
      case 'create-rejected':
      case 'join-rejected': {
        const reason = typeof message['message'] === 'string'
          ? message['message'] : '房间角色冲突，请检查房间号后重试。';
        if (this.roleRegistrationTimedOut || this.roleRegistered || this.options.role === 'guest') {
          // 超时后收到的拒绝可能只是对端暂时占用房间；保留信令会话，低频重试，
          // 让房间释放或对端上线后可以自动恢复，不把用户踢回入口。
          this.emit({ type: 'error', message: reason + '；仍在后台等待房间可用。' });
          this.setState('reconnecting', reason + '；仍在后台等待房间可用');
          this.scheduleRoleRegistrationRetry();
        } else {
          this.clearRoleRegistrationRetry();
          this.roleRegistrationReject?.(new Error(reason));
          this.roleRegistrationResolve = null;
          this.roleRegistrationReject = null;
          this.signaling.send({ type: 'leave' });
          this.signaling.disconnect();
          this.fail(reason);
        }
        break;
      }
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
          this.requestPeerRecovery(
            '对端请求恢复 P2P 连接',
            message['forceReset'] === true,
            message['preserveTransfers'] === true || this.fileTransfers.hasActiveTransfer,
          );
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
        // 对端离开后先等待其重新加入，不向空房间发送 offer/restart-request。
        // 明确主动退出时立即结束旧传输；异常断线则保留任务，允许同一 clientId 恢复。
        const intentional = message['intentional'] === true;
        if (intentional) this.fileTransfers.cancelAll('对方已退出，文件传输已结束');
        this.remoteClientId = null;
        this.remoteConnectionId = null;
        this.transferConnectionPaused = true;
        this.closePeer('remote peer disconnected');
        this.forcePeerReplacement = true;
        this.setState('reconnecting', intentional ? '对方已退出，等待重新加入' : '对方连接暂时中断，等待恢复');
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

  private requestPeerRecovery(message: string, forceNewPeer = false, preserveTransfers = true): void {
    const preserveActiveTransfers = preserveTransfers || this.fileTransfers.hasActiveTransfer;
    if (forceNewPeer) {
      this.transferConnectionPaused = true;
      this.forcePeerReplacement = true;
    }
    this.logP2P('peer.recovery.requested', {
      message, forceNewPeer, preserveTransfers, activeTransfer: this.fileTransfers.hasActiveTransfer,
      peerRecoveryInFlight: this.peerRecoveryInFlight,
    });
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
        ...(preserveActiveTransfers ? { preserveTransfers: true } : {}),
      });
    }
  }

  private scheduleRoleRegistrationRetry(): void {
    if (this.disposed || this.roleRegistrationRetryTimer) return;
    this.roleRegistrationRetryTimer = setTimeout(() => {
      this.roleRegistrationRetryTimer = null;
      if (this.disposed) return;
      if (this.signaling.isConnected) {
        this.signaling.send({ type: this.options.role === 'host' ? 'create' : 'join' });
      }
      this.scheduleRoleRegistrationRetry();
    }, 15000);
  }

  private clearRoleRegistrationRetry(): void {
    if (this.roleRegistrationRetryTimer) clearTimeout(this.roleRegistrationRetryTimer);
    this.roleRegistrationRetryTimer = null;
  }

  private beginRecovery(message: string): void {
    if (this.disposed) return;
    if (!this.recoveryTimer) {
      this.recoveryTimer = setTimeout(() => {
        this.recoveryTimer = null;
        if (this.disposed || ['connected', 'disconnected', 'error'].includes(this.state)) return;
        // 网络恢复超时不等于用户离开房间。保留会话和传输状态，继续尝试恢复，
        // 避免一次暂时性网络故障就把双方踢回创建/加入入口。
        this.peerRecoveryInFlight = false;
        this.emit({ type: 'error', message: '连接暂时无法恢复，仍保留当前房间，正在继续重试。' });
        this.requestPeerRecovery('网络仍未恢复，继续尝试重建 P2P 连接', false, true);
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
          if (!this.authenticated && !this.disposed) {
            this.emit({ type: 'error', message: '连接认证超时，正在重新建立连接。' });
            this.requestPeerRecovery('连接认证超时，正在重新协商', true, true);
          }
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
          this.requestPeerRecovery('P2P 数据通道中断，正在重建连接', true, true);
        }
      },
      onConnectionStateChange: (connectionState) => {
        this.logP2P('peer.connectionState', { connectionState, peerIsCurrent: this.peer === peer });
        if (this.disposed || this.closingPeer || this.peer !== peer) return;
        if (connectionState === 'connected') {
          if (this.iceRecoveryTimer) clearTimeout(this.iceRecoveryTimer);
          this.iceRecoveryTimer = null;
          this.transferConnectionPaused = false;
          this.notifyTransferConnectionReady();
          if (this.authenticated) {
            this.clearRecovery();
            this.setState('connected');
          }
          return;
        }
        if (connectionState === 'disconnected') {
          this.beginRecovery(this.fileTransfers.hasActiveTransfer
            ? '文件传输暂时暂停，正在等待网络恢复'
            : '网络暂时中断，等待恢复');
          if (this.iceRecoveryTimer) clearTimeout(this.iceRecoveryTimer);
          this.iceRecoveryTimer = setTimeout(() => {
            this.iceRecoveryTimer = null;
            if (!this.disposed && this.peer === peer && peer.connectionState === 'disconnected') {
              this.requestPeerRecovery('网络未恢复，正在尝试 ICE 重启', false, true);
            }
          }, 20_000);
          return;
        }
        if (connectionState === 'failed') {
          this.requestPeerRecovery('P2P 网络协商失败，正在尝试 ICE 重启', false, true);
          return;
        }
        if (connectionState === 'closed') {
          this.requestPeerRecovery('P2P 连接已关闭，正在尝试重建', true, true);
        }
      },
      onError: (error, details) => {
        this.logP2P('datachannel.error', {
          peerGeneration, peerIsCurrent: this.peer === peer, error: error.message,
          errorName: error.name, ...details,
        });
        if (!this.disposed && this.peer === peer) this.requestPeerRecovery('P2P 数据通道异常，正在尝试恢复', true, true);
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
      this.transferConnectionPaused = false;
      if (this.authTimer) clearTimeout(this.authTimer);
      this.clearRecovery();
      this.sendControl({ type: 'auth-ok' });
      this.notifyTransferConnectionReady();
      this.setState('connected');
      return;
    }
    if (message['type'] === 'auth-ok' && this.options.role === 'guest') {
      this.authenticated = true;
      this.transferConnectionPaused = false;
      if (this.authTimer) clearTimeout(this.authTimer);
      this.clearRecovery();
      this.notifyTransferConnectionReady();
      this.setState('connected');
      return;
    }
    if (message['type'] === 'auth-fail') {
      this.fail('连接密码错误');
      return;
    }
    if (!this.authenticated) return;
    try {
      if (this.fileTransfers.handleControl(message)) return;
    } catch (error) {
      const messageText = error instanceof Error ? error.message : '文件传输协议错误';
      const transferId = typeof message['id'] === 'string' ? message['id'] : '';
      if (transferId) this.fileTransfers.failTransfer(transferId, messageText);
      this.emit({ type: 'error', message: '文件传输失败：' + messageText });
      return;
    }
    if (message['type'] === 'message' && typeof message['text'] === 'string') {
      if (message['text'].length > 10_000) {
        this.emit({ type: 'error', message: '收到的消息超过长度限制，已忽略该消息。' });
        return;
      }
      this.emit({ type: 'message', text: message['text'], receivedAt: Date.now() });
    }
  }

  private async handleBinary(data: ArrayBuffer | Blob): Promise<void> {
    try {
      await this.fileTransfers.handleBinary(data);
    } catch (error) {
      const messageText = error instanceof Error ? error.message : '文件分片处理失败';
      this.fileTransfers.failIncoming(messageText);
      this.emit({ type: 'error', message: '文件接收失败：' + messageText });
    }
  }

  private async flushIceCandidates(): Promise<void> {
    if (!this.peer || !this.remoteDescriptionReady) return;
    while (this.pendingIceCandidates.length) {
      const candidate = this.pendingIceCandidates.shift();
      if (candidate) await this.peer.addIceCandidate(candidate);
    }
  }

  private isTransferConnectionReady(): boolean {
    return !this.disposed && !this.transferConnectionPaused && this.authenticated && Boolean(this.peer?.isDataChannelOpen);
  }

  private notifyTransferConnectionReady(): void {
    this.fileTransfers?.notifyConnectionReady();
    for (const resolve of this.transferConnectionWaiters) resolve();
    this.transferConnectionWaiters.clear();
  }

  private async waitForTransferConnection(signal: AbortSignal): Promise<void> {
    this.assertActive();
    if (this.isTransferConnectionReady()) return;
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        this.transferConnectionWaiters.delete(onReady);
        signal.removeEventListener('abort', onAbort);
      };
      const onReady = (): void => {
        if (!this.isTransferConnectionReady()) return;
        cleanup();
        resolve();
      };
      const onAbort = (): void => {
        cleanup();
        reject(new Error('文件传输已取消'));
      };
      this.transferConnectionWaiters.add(onReady);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      else onReady();
    });
  }

  private async waitForTransferWritable(signal: AbortSignal): Promise<void> {
    await this.waitForTransferConnection(signal);
    const peer = this.peer;
    if (!peer) throw new Error('P2P 数据通道不可用');
    if (peer.bufferedAmount >= 64 * 1024) {
      await peer.waitForBufferedAmountLow(16 * 1024, signal, 45_000);
    }
  }

  /** 页面卸载时 WebSocket leave 可能来不及送达；用 keepalive beacon 做一次幂等释放。
   * 服务端同时校验 clientId + connectionId，旧页面不能误删同一逻辑身份的新连接。
   */
  private notifyServerLeave(): void {
    if (!this.localConnectionId || typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return;
    try {
      const endpoint = new URL(this.options.signalingUrl ?? MINI_APP_SIGNALING_URL);
      endpoint.protocol = endpoint.protocol === 'wss:' ? 'https:' : 'http:';
      endpoint.pathname = `/rooms/${encodeURIComponent(this.options.roomId)}/leave`;
      endpoint.search = '';
      const body = JSON.stringify({ clientId: this.clientId, connectionId: this.localConnectionId });
      if (!navigator.sendBeacon(endpoint.toString(), body)) {
        void fetch(endpoint.toString(), { method: 'POST', body, keepalive: true }).catch(() => undefined);
      }
    } catch {
      // Beacon 只是卸载阶段的补充；正常 WebSocket leave/close 仍照常执行。
    }
  }

  private sendControl(message: Record<string, unknown>): void {
    const isAuthHandshake = ['auth', 'auth-ok', 'auth-fail'].includes(String(message['type']));
    if (!this.peer || !this.peer.isDataChannelOpen || (!this.authenticated && !isAuthHandshake)) {
      throw new Error('P2P 数据通道不可用');
    }
    this.peer.sendRaw(JSON.stringify(message));
  }

  private assertConnected(): void {
    this.assertActive();
    if (this.transferConnectionPaused || !this.authenticated || !this.peer || !this.peer.isDataChannelOpen || this.peer.connectionState !== 'connected') {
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
    this.forcePeerReplacement = false;
    this.authenticated = false;
    this.remoteDescriptionReady = false;
    this.pendingIceCandidates.length = 0;
  }

  private fail(message: string): void {
    this.logP2P('session.fail', { message, activeTransfer: this.fileTransfers.hasActiveTransfer });
    this.fileTransfers.cancelAll(message);
    this.transferConnectionPaused = true;
    this.notifyTransferConnectionReady();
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
