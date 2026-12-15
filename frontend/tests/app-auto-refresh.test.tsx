import { act, render } from '@testing-library/react-native';
import type { RealtimeEvent } from '@uniclife/shared';

import { AppAutoRefresh } from '../src/features/app-refresh/app-auto-refresh';
import {
  REALTIME_CHANGE_DEBOUNCE_MS,
  REALTIME_FALLBACK_REFRESH_INTERVAL_MS,
} from '../src/features/app-refresh/realtime-policy';

const mockRefresh = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
const mockRefreshIfStale = jest.fn<Promise<void>, [{ staleAfterMs: number }]>()
  .mockResolvedValue(undefined);
const mockActions = { refresh: mockRefresh, refreshIfStale: mockRefreshIfStale };
const mockCreateRealtimeWebSocket = jest.fn<Partial<WebSocket>, [string]>();
let mockOnline = true;

jest.mock('@/app-state', () => ({
  useApp: () => ({
    actions: mockActions,
    state: {
      cabinets: [],
      online: mockOnline,
      offlineMode: false,
      sessionStatus: 'authenticated',
    },
  }),
}));

jest.mock('@/api/session-token', () => ({
  loadSessionToken: () => Promise.resolve('test-session'),
}));

jest.mock('@/api/realtime', () => ({
  ...jest.requireActual('@/api/realtime'),
  createRealtimeWebSocket: (token: string) => mockCreateRealtimeWebSocket(token),
}));

jest.mock('@/api/config', () => ({
  apiConfig: { appEnvironment: 'dev', baseUrl: 'http://localhost:4000/api/v1' },
}));

async function openSocket() {
  const socket = { readyState: WebSocket.OPEN, close: jest.fn() } as unknown as WebSocket;
  mockCreateRealtimeWebSocket.mockReturnValueOnce(socket);
  await render(<AppAutoRefresh />);
  await act(async () => socket.onopen?.({} as Event));
  return socket;
}

function sendWorkspaceChange(socket: WebSocket, cabinetVersion: number) {
  const event: RealtimeEvent = {
    type: 'workspace.changed',
    eventId: `event-${cabinetVersion}`,
    occurredAt: '2026-12-14T00:00:00.000Z',
    cabinetId: 'cabinet-1',
    cabinetVersion,
    resources: ['keys'],
  };
  socket.onmessage?.({ data: JSON.stringify(event) } as MessageEvent);
}

describe('foreground workspace refresh', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockOnline = true;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('checks for stale data even when the realtime socket is open', async () => {
    await openSocket();
    expect(mockRefreshIfStale).toHaveBeenCalledWith({ staleAfterMs: 0 });

    await act(async () => jest.advanceTimersByTime(REALTIME_FALLBACK_REFRESH_INTERVAL_MS));

    expect(mockRefreshIfStale).toHaveBeenLastCalledWith({
      staleAfterMs: REALTIME_FALLBACK_REFRESH_INTERVAL_MS,
    });
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it('runs one follow-up refresh for changes that arrive during a realtime refresh', async () => {
    const socket = await openSocket();
    let finishRefresh!: () => void;
    mockRefresh.mockReturnValueOnce(new Promise<void>((resolve) => {
      finishRefresh = resolve;
    }));

    await act(async () => {
      sendWorkspaceChange(socket, 1);
      jest.advanceTimersByTime(REALTIME_CHANGE_DEBOUNCE_MS);
    });
    expect(mockRefresh).toHaveBeenCalledTimes(1);

    await act(async () => {
      sendWorkspaceChange(socket, 2);
      sendWorkspaceChange(socket, 3);
      jest.advanceTimersByTime(REALTIME_CHANGE_DEBOUNCE_MS);
      finishRefresh();
    });
    expect(mockRefresh).toHaveBeenCalledTimes(1);

    await act(async () => jest.advanceTimersByTime(REALTIME_CHANGE_DEBOUNCE_MS * 2));

    expect(mockRefresh).toHaveBeenCalledTimes(2);
  });

  it('stops realtime and its scheduled refreshes while the workspace is offline', async () => {
    const socket = { readyState: WebSocket.OPEN, close: jest.fn() } as unknown as WebSocket;
    mockCreateRealtimeWebSocket.mockReturnValueOnce(socket);
    const screen = await render(<AppAutoRefresh />);
    await act(async () => sendWorkspaceChange(socket, 1));

    mockOnline = false;
    await screen.rerender(<AppAutoRefresh />);
    expect(socket.close).toHaveBeenCalledTimes(1);
    await act(async () => {
      socket.onopen?.({} as Event);
      socket.onclose?.({ code: 4001 } as CloseEvent);
      jest.advanceTimersByTime(REALTIME_FALLBACK_REFRESH_INTERVAL_MS * 2);
    });

    expect(mockCreateRealtimeWebSocket).toHaveBeenCalledTimes(1);
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(mockRefreshIfStale).not.toHaveBeenCalled();
  });
});
