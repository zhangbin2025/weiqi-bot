/**
 * @fileoverview 信令客户端 - WebSocket 信令服务器连接管理
 */

import type { ISignalingMessage, SignalingMessageType } from './types';

/** 信令客户端配置 */
export interface ISignalingClientConfig {
  url: string;
  roomId?: string | undefined;
  clientId?: string | undefined;
  /** 是否为断线恢复会话；false 时服务端断开立即释放连接名额。 */
  resumeSession?: boolean | undefined;
  heartbeatInterval?: number | undefined;
  reconnectInterval?: number | undefined;
  maxReconnectAttempts?: number | undefined;
}

/**
 * 在同一浏览器标签页内复用逻辑客户端 ID。
 * 页面路由切换会销毁旧 Tunnel 实例，但 sessionStorage 可让新实例
 * 在旧 WebSocket close 事件到达前以同一 ID 替换旧连接。
 */
export function getOrCreateSessionClientId(storageKey: string, prefix: string): string {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const existing = sessionStorage.getItem(storageKey);
      if (existing && /^[a-zA-Z0-9_-]{8,80}$/.test(existing)) return existing;
      const created = prefix + crypto.randomUUID();
      sessionStorage.setItem(storageKey, created);
      return created;
    }
  } catch {
    // 隐私模式或受限 WebView 不允许 sessionStorage 时退回实例级 ID。
  }
  return prefix + crypto.randomUUID();
}

/** 信令客户端回调 */
export interface ISignalingClientCallbacks {
  onConnect?: (isReconnect?: boolean) => void;
  onDisconnect?: () => void;
  onMessage?: (message: ISignalingMessage) => void;
  onError?: (error: Error) => void;
  onHeartbeatTimeout?: () => void; // 心跳超时回调
  onTurnCredentials?: (credentials: { urls: string; username: string; credential: string }) => void; // TURN 凭证回调
}

/**
 * 信令客户端
 * @ai-example
 * const client = new SignalingClient({ url: 'wss://api.weiqi.lol/ws/signal' });
 * client.setCallbacks({ onMessage: (msg) => console.log(msg) });
 * await client.connect('ROOM123');
 */
export class SignalingClient {
  private url: string;
  private ws: WebSocket | null = null;
  private heartbeatInterval?: ReturnType<typeof setInterval> | undefined;
  private reconnectAttempts = 0;
  private maxReconnectAttempts: number;
  private reconnectInterval: number;
  private heartbeatMs: number;
  private missedHeartbeats = 0; // 未收到的心跳计数
  private callbacks: ISignalingClientCallbacks = {};
  private roomId: string | null = null;
  private clientId: string | null = null;
  private resumeSession: boolean;
  private hasConnected = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null; // 重连定时器
  private connectionGeneration = 0;

  constructor(config: ISignalingClientConfig) {
    this.url = config.url;
    this.clientId = config.clientId ?? null;
    this.resumeSession = config.resumeSession ?? true;
    this.heartbeatMs = config.heartbeatInterval ?? 5000;
    this.reconnectInterval = config.reconnectInterval ?? 3000;
    this.maxReconnectAttempts = config.maxReconnectAttempts ?? 3;
  }

  async connect(roomId: string): Promise<void> {
    const generation = ++this.connectionGeneration;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const previous = this.ws;
    this.ws = null;
    if (previous) {
      previous.onclose = null;
      previous.onmessage = null;
      previous.onerror = null;
      previous.close(4001, 'Replaced by new connection');
    }

    this.roomId = roomId;
    const target = new URL(this.url);
    target.searchParams.set('room', roomId);
    if (this.clientId) target.searchParams.set('clientId', this.clientId);
    target.searchParams.set('resume', this.resumeSession ? '1' : '0');
    const fullUrl = target.toString();
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(fullUrl);
      this.ws = ws;
      const isCurrent = (): boolean => this.ws === ws && this.connectionGeneration === generation;
      const timeout = setTimeout(() => {
        if (!isCurrent()) return;
        ws.close(4000, 'Connection timeout');
        reject(new Error('连接超时'));
      }, 10000);

      ws.onopen = () => {
        if (!isCurrent()) return;
        clearTimeout(timeout);
        const isReconnect = this.hasConnected;
        this.hasConnected = true;
        this.reconnectAttempts = 0;
        this.startHeartbeat(ws, generation);
        this.callbacks.onConnect?.(isReconnect);
        resolve();
      };

      ws.onerror = () => {
        if (!isCurrent()) return;
        clearTimeout(timeout);
        // 不能只 reject：重连阶段的失败 socket 会一直占据 this.ws，阻止后续重连。
        // 触发 close 统一清理 this.ws 并进入 handleReconnect。
        reject(new Error('WebSocket 连接错误'));
        if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
          ws.close(4000, 'Connection error');
        }
      };

      ws.onclose = () => {
        if (!isCurrent()) return;
        clearTimeout(timeout);
        this.stopHeartbeat();
        this.ws = null;
        this.callbacks.onDisconnect?.();
        this.handleReconnect(generation);
      };

      ws.onmessage = (event) => {
        if (isCurrent()) this.handleMessage(event.data);
      };
    });
  }

  disconnect(): void {
    this.connectionGeneration++;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    // 清除 onclose 回调，避免 disconnect 触发 handleReconnect
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close(1000, 'Client disconnect');
      this.ws = null;
    }
    this.reconnectAttempts = 0;
  }

  send(message: ISignalingMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      console.warn('[SignalingClient] WebSocket not open, message dropped:', message.type);
      return false;
    }
    this.ws.send(JSON.stringify(message));
    return true;
  }

  setCallbacks(callbacks: ISignalingClientCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private handleMessage(data: string): void {
    try {
      const msg = JSON.parse(data) as ISignalingMessage & { turn?: { urls: string; username: string; credential: string } };
      if (msg.type === 'pong') {
        // 收到 pong，重置心跳计数
        this.missedHeartbeats = 0;
        return;
      }
      
      // 处理 connected 消息中的 TURN 凭证
      if (msg.type === 'connected' && msg.turn) {
        this.callbacks.onTurnCredentials?.(msg.turn);
      }
      
      this.callbacks.onMessage?.(msg);
    } catch {
      this.callbacks.onError?.(new Error('消息解析失败'));
    }
  }

  private startHeartbeat(ws: WebSocket, generation: number): void {
    this.missedHeartbeats = 0;
    this.heartbeatInterval = setInterval(() => {
      if (this.ws !== ws || this.connectionGeneration !== generation || ws.readyState !== WebSocket.OPEN) return;
      this.missedHeartbeats++;
      if (this.missedHeartbeats > 3) {
        this.stopHeartbeat();
        ws.close(4000, 'Heartbeat timeout');
        this.callbacks.onHeartbeatTimeout?.();
        return;
      }
      ws.send(JSON.stringify({ type: 'ping' }));
    }, this.heartbeatMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
  }

  private handleReconnect(generation: number): void {
    if (this.connectionGeneration !== generation || this.ws) return;
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.callbacks.onError?.(new Error('重连次数已达上限'));
      return;
    }
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.connectionGeneration === generation && !this.ws && this.roomId) {
        const reconnect = this.connect(this.roomId);
        const reconnectGeneration = generation + 1;
        reconnect.catch((error) => {
          if (this.connectionGeneration === reconnectGeneration) this.callbacks.onError?.(error);
        });
      }
    }, this.reconnectInterval);
  }
}