import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { createRealtimeWebSocket, parseRealtimeEvent } from '@/api/realtime';
import { loadSessionToken } from '@/api/session-token';
import { useApp } from '@/app-state';

import {
  REALTIME_CHANGE_DEBOUNCE_MS,
  REALTIME_FALLBACK_REFRESH_INTERVAL_MS,
  realtimeReconnectDelay,
} from './realtime-policy';

function isAppActive(): boolean {
  return AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
}

export function AppAutoRefresh() {
  const { actions, state } = useApp();
  const syncEnabled = state.sessionStatus === 'authenticated' && state.online && !state.offlineMode;
  const cabinetVersions = useRef(new Map<string, number>());

  useEffect(() => {
    cabinetVersions.current = new Map(
      state.cabinets.map((cabinet) => [cabinet.id, cabinet.version]),
    );
  }, [state.cabinets]);

  useEffect(() => {
    if (!syncEnabled) return;

    let active = isAppActive();
    let changePending = false;
    let changeRefreshTimer: ReturnType<typeof setTimeout> | undefined;
    let connectionNeedsCatchup = true;
    let connecting = false;
    let disposed = false;
    let refreshingChanges = false;
    let reconnectAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let socket: WebSocket | null = null;

    const refreshQuietly = (staleAfterMs = 0) => {
      void actions.refreshIfStale({ staleAfterMs }).catch(() => undefined);
    };

    const scheduleChangeRefresh = () => {
      changePending = true;
      if (changeRefreshTimer || refreshingChanges) return;
      changeRefreshTimer = setTimeout(() => {
        changeRefreshTimer = undefined;
        if (disposed || !active) return;
        changePending = false;
        refreshingChanges = true;
        // A realtime change may be newer than a workspace request already in flight.
        void actions.refresh().catch(() => undefined).finally(() => {
          refreshingChanges = false;
          if (changePending && !disposed && active) scheduleChangeRefresh();
        });
      }, REALTIME_CHANGE_DEBOUNCE_MS);
    };

    const clearReconnectTimer = () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    };

    const scheduleReconnect = () => {
      if (disposed || !active || reconnectTimer) return;
      const delay = realtimeReconnectDelay(reconnectAttempt);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        void connect();
      }, delay);
    };

    const connect = async () => {
      if (
        disposed ||
        !active ||
        connecting ||
        socket?.readyState === WebSocket.CONNECTING ||
        socket?.readyState === WebSocket.OPEN
      ) return;

      connecting = true;
      const token = await loadSessionToken().catch(() => null);
      connecting = false;
      if (disposed || !active) return;
      if (!token) {
        refreshQuietly();
        scheduleReconnect();
        return;
      }

      const nextSocket = createRealtimeWebSocket(token);
      socket = nextSocket;
      nextSocket.onopen = () => {
        if (disposed || !active || socket !== nextSocket) return;
        reconnectAttempt = 0;
        if (connectionNeedsCatchup) {
          connectionNeedsCatchup = false;
          refreshQuietly();
        }
      };
      nextSocket.onmessage = (message) => {
        if (disposed || !active || socket !== nextSocket) return;
        const event = parseRealtimeEvent(message.data);
        if (!event) return;
        if (event.type === 'support.message_created') {
          scheduleChangeRefresh();
          return;
        }
        if (event.type !== 'workspace.changed') return;
        const currentVersion = cabinetVersions.current.get(event.cabinetId);
        if (currentVersion !== undefined && currentVersion >= event.cabinetVersion) return;
        scheduleChangeRefresh();
      };
      nextSocket.onerror = () => undefined;
      nextSocket.onclose = (event) => {
        if (disposed || socket !== nextSocket) return;
        socket = null;
        if (!active) return;
        connectionNeedsCatchup = true;
        if (event.code === 4001) refreshQuietly();
        scheduleReconnect();
      };
    };

    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        active = true;
        connectionNeedsCatchup = false;
        if (changePending) scheduleChangeRefresh();
        else refreshQuietly();
        void connect();
      } else {
        active = false;
        clearReconnectTimer();
        socket?.close(1000, 'app-background');
        socket = null;
      }
    });
    const fallbackInterval = setInterval(() => {
      if (active) {
        refreshQuietly(REALTIME_FALLBACK_REFRESH_INTERVAL_MS);
      }
    }, REALTIME_FALLBACK_REFRESH_INTERVAL_MS);

    if (active) void connect();

    return () => {
      disposed = true;
      clearReconnectTimer();
      if (changeRefreshTimer) clearTimeout(changeRefreshTimer);
      clearInterval(fallbackInterval);
      subscription.remove();
      socket?.close(1000, 'app-disposed');
      socket = null;
    };
  }, [actions, syncEnabled]);

  return null;
}
