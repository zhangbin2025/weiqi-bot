/**
 * @fileoverview WebRTC P2P 连接管理
 */

import type { IGameEndMessage, IMoveMessage, IPassMessage, PlayerColor } from './types';

/** WebRTC 配置 */
export interface IPeerConnectionConfig {
  iceServers?: Array<{
    urls: string | string[];
    username?: string | undefined;
    credential?: string | undefined;
  }>;
  dataChannelLabel?: string | undefined;
}

/** P2P 消息类型 */
export type P2PMessageType =
  | 'move' | 'pass' | 'undo-request' | 'undo-response'
  | 'resign' | 'game-end' | 'state-sync' | 'heartbeat'
  | 'request-count' | 'count-response' | 'count-trigger' | 'count-result';

/** P2P 消息 */
type P2PMessage = IMoveMessage | IPassMessage | IGameEndMessage | {
  type: 'undo-request' | 'undo-response' | 'heartbeat' | 'state-sync' | 'request-count' | 'count-response' | 'count-trigger' | 'count-result';
  [key: string]: unknown;
};

/** P2P 连接回调 */
export interface IPeerConnectionCallbacks {
  onOpen?: () => void;
  onClose?: () => void;
  onData?: (data: P2PMessage) => void;
  /** 原始 DataChannel 数据；仅供新增通用传输使用，不改变 JSON 消息回调。 */
  onRawData?: (data: string | ArrayBuffer | Blob) => void;
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
  onIceConnectionStateChange?: (state: RTCIceConnectionState) => void;
  onIceGatheringStateChange?: (state: RTCIceGatheringState) => void;
  onSignalingStateChange?: (state: RTCSignalingState) => void;
  onDataChannelCreated?: (details: Record<string, unknown>) => void;
  onDataChannelClosing?: (reason: string | undefined, details: Record<string, unknown>) => void;
  onDataChannelStateChange?: (state: RTCDataChannelState, details?: Record<string, unknown>) => void;
  onError?: (error: Error, details?: Record<string, unknown>) => void;
  onIceCandidate?: (candidate: RTCIceCandidateInit) => void;
}

/** ICE 候选 */
export interface RTCIceCandidateInit {
  candidate?: string | undefined;
  sdpMid?: string | null | undefined;
  sdpMLineIndex?: number | null | undefined;
}

/**
 * WebRTC P2P 连接管理器
 * @ai-example
 * const pc = new PeerConnection({ iceServers: [...] });
 * pc.setCallbacks({ onData: (msg) => console.log(msg) });
 * await pc.createOffer();
 */
export class PeerConnection {
  private pc: RTCPeerConnection | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private config: IPeerConnectionConfig;
  private callbacks: IPeerConnectionCallbacks = {};

  constructor(config: IPeerConnectionConfig = {}) {
    this.config = {
      iceServers: config.iceServers ?? [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
      dataChannelLabel: config.dataChannelLabel ?? 'game',
    };
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    this.pc = new RTCPeerConnection({ iceServers: this.config.iceServers as RTCIceServer[] | undefined } as RTCConfiguration);
    this.dataChannel = this.pc.createDataChannel(this.config.dataChannelLabel!);
    this.setupDataChannel('local');
    this.setupPeerConnection();

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    return offer;
  }

  async handleOffer(offer: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
    // ICE restart 使用原 PeerConnection，保留原 DataChannel；新会话则创建新连接。
    if (!this.pc || this.pc.signalingState === 'closed') {
      this.pc = new RTCPeerConnection({ iceServers: this.config.iceServers as RTCIceServer[] | undefined } as RTCConfiguration);
      this.setupPeerConnection();
    }

    await this.pc.setRemoteDescription(offer);
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    return answer;
  }

  /** 在现有 PeerConnection 上生成 ICE restart offer。 */
  async createIceRestartOffer(): Promise<RTCSessionDescriptionInit> {
    if (!this.pc || this.pc.signalingState === 'closed') throw new Error('P2P 连接不可用于 ICE 重启');
    const offer = await this.pc.createOffer({ iceRestart: true });
    await this.pc.setLocalDescription(offer);
    return offer;
  }

  async handleAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
    await this.pc?.setRemoteDescription(answer as globalThis.RTCSessionDescriptionInit);
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    await this.pc?.addIceCandidate(candidate as globalThis.RTCIceCandidateInit);
  }

  send(data: P2PMessage): void {
    if (this.dataChannel?.readyState === 'open') {
      this.dataChannel.send(JSON.stringify(data));
    }
  }

  /** 发送原始 DataChannel 数据，不经过 JSON 序列化。 */
  sendRaw(data: string | ArrayBuffer | Blob | ArrayBufferView): void {
    if (this.dataChannel?.readyState !== 'open') throw new Error('P2P 数据通道尚未打开');
    if (typeof data === 'string') {
      this.dataChannel.send(data);
      return;
    }
    if (data instanceof ArrayBuffer) {
      this.dataChannel.send(data);
      return;
    }
    if (data instanceof Blob) {
      this.dataChannel.send(data);
      return;
    }
    // Copy views into an ArrayBuffer-backed Uint8Array so DOM typings accept
    // both ArrayBuffer and SharedArrayBuffer-backed input views.
    const bytes = new Uint8Array(data.byteLength);
    bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    this.dataChannel.send(bytes);
  }

  setCallbacks(callbacks: IPeerConnectionCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  /** 添加 ICE 服务器（在 createOffer/handleOffer 之前调用，确保 TURN 凭证生效） */
  addIceServers(servers: Array<{ urls: string | string[]; username?: string; credential?: string }>): void {
    this.config.iceServers = [...(this.config.iceServers ?? []), ...servers];
  }

  get connectionState(): RTCPeerConnectionState {
    return this.pc?.connectionState ?? 'closed';
  }

  get isDataChannelOpen(): boolean {
    return this.dataChannel?.readyState === 'open';
  }

  /** 当前 DataChannel 缓冲区待发送字节数 */
  get bufferedAmount(): number {
    return this.dataChannel?.bufferedAmount ?? 0;
  }

  /**
   * 注册缓冲区低水位回调，用于流控。
   * 当 bufferedAmount 降到 threshold 以下时触发回调。
   * 调用后会设置 bufferedAmountLowThreshold 并绑定 onbufferedamountlow。
   */
  onBufferedAmountLow(callback: () => void, threshold: number = 8192): void {
    if (!this.dataChannel) return;
    this.dataChannel.bufferedAmountLowThreshold = threshold;
    this.dataChannel.onbufferedamountlow = () => callback();
  }

  /** 清除缓冲区低水位回调 */
  clearBufferedAmountLow(): void {
    if (this.dataChannel) {
      this.dataChannel.onbufferedamountlow = null;
    }
  }

  /** 等待 DataChannel 缓冲区降至阈值；通道关闭或任务取消时立即拒绝。 */
  async waitForBufferedAmountLow(threshold: number, signal?: AbortSignal, timeoutMs = 15_000): Promise<void> {
    const channel = this.dataChannel;
    if (!channel || channel.readyState !== 'open') throw new Error('P2P 数据通道已关闭');
    if (channel.bufferedAmount <= threshold) return;

    await new Promise<void>((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const cleanup = (): void => {
        if (timeout) clearTimeout(timeout);
        channel.removeEventListener('bufferedamountlow', onLow);
        channel.removeEventListener('close', onClose);
        channel.removeEventListener('error', onError);
        signal?.removeEventListener('abort', onAbort);
      };
      const finish = (error?: Error): void => {
        cleanup();
        if (error) reject(error);
        else resolve();
      };
      const onLow = (): void => {
        if (channel.bufferedAmount <= threshold) finish();
      };
      const onClose = (): void => finish(new Error('P2P 数据通道已关闭'));
      const onError = (): void => finish(new Error('P2P 数据通道发生错误'));
      const onAbort = (): void => finish(new Error('文件传输已取消'));

      timeout = setTimeout(() => finish(new Error('文件发送流控等待超时')), timeoutMs);
      channel.bufferedAmountLowThreshold = threshold;
      channel.addEventListener('bufferedamountlow', onLow);
      channel.addEventListener('close', onClose, { once: true });
      channel.addEventListener('error', onError, { once: true });
      signal?.addEventListener('abort', onAbort, { once: true });

      if (signal?.aborted) onAbort();
      else if (channel.readyState !== 'open') onClose();
      else onLow();
    });
  }

  close(reason?: string): void {
    const channel = this.dataChannel;
    if (channel) {
      this.callbacks.onDataChannelClosing?.(reason, this.getDataChannelDiagnostics(channel, 'close.requested'));
      channel.close();
    }
    this.pc?.close();
    this.dataChannel = null;
    this.pc = null;
  }

  private setupPeerConnection(): void {
    const pc = this.pc;
    if (!pc) return;

    pc.onicecandidate = (event) => {
      if (this.pc === pc && event.candidate) {
        this.callbacks.onIceCandidate?.(event.candidate.toJSON());
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.pc === pc) this.callbacks.onConnectionStateChange?.(pc.connectionState);
    };
    pc.oniceconnectionstatechange = () => {
      if (this.pc === pc) this.callbacks.onIceConnectionStateChange?.(pc.iceConnectionState);
    };
    pc.onicegatheringstatechange = () => {
      if (this.pc === pc) this.callbacks.onIceGatheringStateChange?.(pc.iceGatheringState);
    };
    pc.onsignalingstatechange = () => {
      if (this.pc === pc) this.callbacks.onSignalingStateChange?.(pc.signalingState);
    };

    pc.ondatachannel = (event) => {
      if (this.pc !== pc) return;
      this.dataChannel = event.channel;
      this.setupDataChannel('remote');
    };
  }

  private getDataChannelDiagnostics(channel: RTCDataChannel, eventType: string): Record<string, unknown> {
    return {
      eventType,
      channelId: channel.id,
      label: channel.label,
      protocol: channel.protocol,
      readyState: channel.readyState,
      bufferedAmount: channel.bufferedAmount,
      bufferedAmountLowThreshold: channel.bufferedAmountLowThreshold,
      ordered: channel.ordered,
      maxRetransmits: channel.maxRetransmits,
      maxPacketLifeTime: channel.maxPacketLifeTime,
      negotiated: channel.negotiated,
    };
  }

  private setupDataChannel(source: 'local' | 'remote' = 'local'): void {
    const channel = this.dataChannel;
    if (!channel) return;
    this.callbacks.onDataChannelCreated?.({
      source,
      ...this.getDataChannelDiagnostics(channel, 'created'),
    });

    channel.onopen = () => {
      if (this.dataChannel === channel) {
        this.callbacks.onDataChannelStateChange?.(channel.readyState, this.getDataChannelDiagnostics(channel, 'open'));
        this.callbacks.onOpen?.();
      }
    };
    channel.onclose = () => {
      if (this.dataChannel === channel) {
        this.callbacks.onDataChannelStateChange?.(channel.readyState, this.getDataChannelDiagnostics(channel, 'close'));
        this.callbacks.onClose?.();
      }
    };
    channel.onerror = (event) => {
      if (this.dataChannel === channel) {
        const rtcError = (event as Event & { error?: {
          name?: string; message?: string; errorDetail?: string; sctpCauseCode?: number;
          receivedAlert?: number; sentAlert?: number; url?: string;
        } }).error;
        const details = {
          ...this.getDataChannelDiagnostics(channel, 'error'),
          eventType: event.type,
          errorName: rtcError?.name ?? 'RTCDataChannelError',
          errorMessage: rtcError?.message,
          errorDetail: rtcError?.errorDetail,
          sctpCauseCode: rtcError?.sctpCauseCode,
          receivedAlert: rtcError?.receivedAlert,
          sentAlert: rtcError?.sentAlert,
          url: rtcError?.url,
        };
        const error = new Error(rtcError?.message || 'DataChannel 错误');
        error.name = rtcError?.name || 'RTCDataChannelError';
        this.callbacks.onDataChannelStateChange?.(channel.readyState, details);
        this.callbacks.onError?.(error, details);
      }
    };
    channel.binaryType = 'arraybuffer';
    channel.onmessage = (event) => {
      if (this.dataChannel !== channel) return;
      if (typeof event.data !== 'string') {
        this.callbacks.onRawData?.(event.data as ArrayBuffer | Blob);
        return;
      }
      this.callbacks.onRawData?.(event.data);
      try {
        const data = JSON.parse(event.data) as P2PMessage;
        this.callbacks.onData?.(data);
      } catch {
        // 仅启用原始数据通道的调用方可以处理非 JSON 字符串；旧调用方保留原错误行为。
        if (!this.callbacks.onRawData) this.callbacks.onError?.(new Error('消息解析失败'));
      }
    };
  }
}
