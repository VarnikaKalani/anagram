"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useState } from "react";
import { pointsForLength } from "../lib/scoring";
import type {
  ApiResponse,
  DifficultyMode,
  RoomState,
  RoomStatePayload,
  WordSubmitPayload,
  YouState
} from "../shared/types";

type ConnectionState = "connecting" | "online" | "offline";
type ToastKind = "success" | "error" | "info";

interface ToastState {
  id: number;
  text: string;
  kind: ToastKind;
}

interface ReconnectSession {
  code: string;
  name: string;
  playerId: string;
  reconnectToken: string;
}

const SESSION_KEY = "anagram_arena_session";
const PLAYER_NAME_KEY = "anagram_arena_name";
const DIFFICULTY_LABELS: Record<DifficultyMode, string> = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard"
};

export default function AnagramDuelApp() {
  const [connectionState, setConnectionState] = useState<ConnectionState>("online");
  const [room, setRoom] = useState<RoomState | null>(null);
  const [you, setYou] = useState<YouState | null>(null);
  const [nameInput, setNameInput] = useState("Player 1");
  const [selectedMode, setSelectedMode] = useState<DifficultyMode>("medium");
  const [joinCodeInput, setJoinCodeInput] = useState("");
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(Date.now());
  const [burstIds, setBurstIds] = useState<number[]>([]);
  const [roundAllValidWords, setRoundAllValidWords] = useState<string[]>([]);
  const [showRulesModal, setShowRulesModal] = useState(false);

  const myPlayer = useMemo(() => {
    if (!room || !you) return null;
    return room.players.find((player) => player.id === you.id) ?? null;
  }, [room, you]);

  const opponentPlayer = useMemo(() => {
    if (!room || !you) return null;
    return room.players.find((player) => player.id !== you.id) ?? null;
  }, [room, you]);

  const remainingMs = useMemo(() => {
    if (!room || room.status !== "playing" || room.startTime === null) return 0;
    const endAt = room.startTime + room.durationSec * 1000;
    return Math.max(0, endAt - (nowMs + clockOffsetMs));
  }, [room, nowMs, clockOffsetMs]);

  const disconnectRemainingSec = useMemo(() => {
    if (!room?.disconnectGraceEndsAt || room.status !== "playing") return 0;
    const ms = Math.max(0, room.disconnectGraceEndsAt - (nowMs + clockOffsetMs));
    return Math.ceil(ms / 1000);
  }, [room, nowMs, clockOffsetMs]);

  const currentWord = useMemo(() => {
    if (!room) return "";
    return selectedIndices.map((index) => room.letters[index] ?? "").join("");
  }, [room, selectedIndices]);

  const submitDisabled = currentWord.length < 3 || room?.status !== "playing";
  const isHost = Boolean(room && you && room.hostId === you.id);
  const connectionLabel = connectionState === "online" ? "connected" : connectionState;
  const canStart = Boolean(
    isHost &&
    room &&
    room.players.length === 2 &&
    room.players.every((player) => player.connected) &&
    connectionState === "online"
  );

  const pushToast = useCallback((text: string, kind: ToastKind = "info") => {
    setToast({ id: Date.now(), text, kind });
  }, []);

  const triggerBurst = useCallback(() => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setBurstIds((prev) => [...prev, id]);
    window.setTimeout(() => {
      setBurstIds((prev) => prev.filter((entry) => entry !== id));
    }, 750);
  }, []);

  const playSuccessTone = useCallback(() => {
    if (!soundEnabled || typeof window === "undefined") return;
    const AudioCtx = window.AudioContext || (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.value = 720;
    gain.gain.value = 0.001;
    osc.connect(gain);
    gain.connect(ctx.destination);
    const now = ctx.currentTime;
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    osc.start(now);
    osc.stop(now + 0.24);
    window.setTimeout(() => void ctx.close(), 260);
  }, [soundEnabled]);

  const persistSession = useCallback((session: ReconnectSession) => {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }, []);

  const clearSession = useCallback(() => {
    window.sessionStorage.removeItem(SESSION_KEY);
    window.localStorage.removeItem(SESSION_KEY);
  }, []);

  const applyRoomPayload = useCallback(
    (payload: RoomStatePayload, showNotice = true) => {
      setRoom(payload.room);
      setYou(payload.you);
      setClockOffsetMs(payload.serverNow - Date.now());
      persistSession({
        code: payload.room.code,
        name: payload.you.name,
        playerId: payload.you.id,
        reconnectToken: payload.you.reconnectToken
      });
      if (showNotice && payload.notice) {
        pushToast(payload.notice, "info");
      }
      if (payload.room.status !== "playing") {
        setSelectedIndices([]);
      }
      if (payload.room.status === "finished") {
        if (payload.allValidWords) {
          setRoundAllValidWords(payload.allValidWords);
        }
      } else {
        setRoundAllValidWords([]);
      }
    },
    [persistSession, pushToast]
  );

  const requestApi = useCallback(async <T,>(path: string, init?: RequestInit): Promise<ApiResponse<T>> => {
    try {
      const response = await fetch(path, {
        ...init,
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          ...(init?.headers ?? {})
        }
      });
      const parsed = (await response.json()) as ApiResponse<T>;
      if (parsed.ok) {
        setConnectionState("online");
        return parsed;
      }
      setConnectionState(response.status >= 500 ? "offline" : "online");
      return parsed;
    } catch {
      setConnectionState("offline");
      return {
        ok: false,
        errorCode: "UNKNOWN",
        message: "Unable to reach server. Please try again."
      };
    }
  }, []);

  const pollRoomState = useCallback(
    async (quiet = true) => {
      if (!room || !you) return;
      const query = new URLSearchParams({
        code: room.code,
        playerId: you.id,
        reconnectToken: you.reconnectToken,
        t: String(Date.now())
      });
      const result = await requestApi<RoomStatePayload>(`/api/room/state?${query.toString()}`);
      if (!result.ok) {
        if (result.errorCode === "ROOM_NOT_FOUND") {
          clearSession();
          setRoom(null);
          setYou(null);
          setRoundAllValidWords([]);
          if (!quiet) {
            pushToast("Room not found.", "error");
          }
        } else if (!quiet) {
          pushToast(result.message, "error");
        }
        return;
      }

      const previousStatus = room.status;
      applyRoomPayload(result.data, false);
      if (previousStatus !== "finished" && result.data.room.status === "finished") {
        if (result.data.endReason === "all_words_found") {
          pushToast("Round ended early: all valid words were found.", "info");
        } else if (result.data.endReason === "disconnect_timeout") {
          pushToast("Round ended: opponent did not reconnect in time.", "error");
        } else {
          pushToast("Time is up.", "info");
        }
      }
    },
    [applyRoomPayload, clearSession, pushToast, requestApi, room, you]
  );

  useEffect(() => {
    // Drop legacy shared session key from localStorage to avoid cross-tab identity collisions.
    window.localStorage.removeItem(SESSION_KEY);
    const storedName = window.localStorage.getItem(PLAYER_NAME_KEY);
    if (storedName) {
      setNameInput(storedName.slice(0, 24));
    }

    const rawSession = window.sessionStorage.getItem(SESSION_KEY);
    if (rawSession) {
      try {
        const session = JSON.parse(rawSession) as ReconnectSession;
        setConnectionState("connecting");
        void requestApi<RoomStatePayload>(
          `/api/room/state?${new URLSearchParams({
            code: session.code,
            playerId: session.playerId,
            reconnectToken: session.reconnectToken
          }).toString()}`
        ).then((result) => {
          if (!result.ok) {
            clearSession();
            setRoom(null);
            setYou(null);
            return;
          }
          applyRoomPayload(result.data, false);
        });
      } catch {
        clearSession();
      }
    }

    const ticker = window.setInterval(() => setNowMs(Date.now()), 120);
    return () => window.clearInterval(ticker);
  }, [applyRoomPayload, clearSession, requestApi]);

  useEffect(() => {
    if (!room || !you) {
      return;
    }
    const timer = window.setInterval(() => {
      void pollRoomState(true);
    }, 700);
    return () => window.clearInterval(timer);
  }, [pollRoomState, room, you]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape" && showRulesModal) {
        setShowRulesModal(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [showRulesModal]);

  const submitCurrentWord = useCallback(
    async (rawWord: string) => {
      if (!room || !you) return;
      const result = await requestApi<WordSubmitPayload>("/api/word/submit", {
        method: "POST",
        body: JSON.stringify({
          code: room.code,
          playerId: you.id,
          word: rawWord
        })
      });
      if (!result.ok) {
        pushToast(result.message, "error");
        return;
      }

      applyRoomPayload(
        {
          room: result.data.room,
          you: result.data.you,
          serverNow: result.data.serverNow,
          allValidWords: result.data.allValidWords,
          endReason: result.data.endReason
        },
        false
      );

      setSelectedIndices([]);
      if (result.data.wordResult.ok) {
        triggerBurst();
        playSuccessTone();
        pushToast(
          `${result.data.wordResult.word.toUpperCase()} accepted (+${result.data.wordResult.points ?? 0})`,
          "success"
        );
      } else {
        pushToast(result.data.wordResult.message, "error");
      }

      if (result.data.endReason === "all_words_found") {
        pushToast("Round ended early: all valid words were found.", "info");
      } else if (result.data.endReason === "disconnect_timeout") {
        pushToast("Round ended: opponent did not reconnect in time.", "error");
      } else if (result.data.endReason === "time_up") {
        pushToast("Time is up.", "info");
      }
    },
    [applyRoomPayload, playSuccessTone, pushToast, requestApi, room, triggerBurst, you]
  );

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!room || room.status !== "playing") return;

      if (event.key === "Enter") {
        event.preventDefault();
        const word = selectedIndices.map((index) => room.letters[index] ?? "").join("").toLowerCase();
        if (word.length < 3) {
          setSelectedIndices([]);
          pushToast("Words must be at least 3 letters.", "error");
          return;
        }
        if (myPlayer?.words.some((entry) => entry.text === word)) {
          setSelectedIndices([]);
          pushToast("You already found that word.", "error");
          return;
        }
        void submitCurrentWord(word);
        return;
      }

      if (event.key === "Backspace") {
        event.preventDefault();
        setSelectedIndices((prev) => prev.slice(0, -1));
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        setSelectedIndices([]);
        return;
      }

      const key = event.key.toLowerCase();
      if (!/^[a-z]$/.test(key)) return;
      const nextIndex = room.letters.findIndex((letter, index) => letter === key && !selectedIndices.includes(index));
      if (nextIndex >= 0) {
        event.preventDefault();
        setSelectedIndices((prev) => [...prev, nextIndex]);
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [myPlayer, pushToast, room, selectedIndices, submitCurrentWord]);

  const createRoom = async () => {
    const cleanName = nameInput.trim().slice(0, 24);
    if (!cleanName) {
      pushToast("Enter your name first.", "error");
      return;
    }
    window.localStorage.setItem(PLAYER_NAME_KEY, cleanName);
    setConnectionState("connecting");
    const result = await requestApi<RoomStatePayload>("/api/room/create", {
      method: "POST",
      body: JSON.stringify({ name: cleanName, mode: selectedMode })
    });
    if (!result.ok) {
      pushToast(result.message, "error");
      return;
    }
    applyRoomPayload(result.data);
  };

  const joinRoom = async () => {
    const cleanName = nameInput.trim().slice(0, 24);
    const cleanCode = joinCodeInput.replace(/\D/g, "").slice(0, 6);
    if (!cleanName) {
      pushToast("Enter your name first.", "error");
      return;
    }
    if (cleanCode.length !== 6) {
      pushToast("Room code must be 6 digits.", "error");
      return;
    }
    window.localStorage.setItem(PLAYER_NAME_KEY, cleanName);
    setConnectionState("connecting");
    const result = await requestApi<RoomStatePayload>("/api/room/join", {
      method: "POST",
      body: JSON.stringify({
        code: cleanCode,
        name: cleanName
      })
    });
    if (!result.ok) {
      pushToast(result.message, "error");
      return;
    }
    applyRoomPayload(result.data);
  };

  const startRound = useCallback(async () => {
    if (!room || !you) return;
    setConnectionState("connecting");
    const result = await requestApi<RoomStatePayload>("/api/game/start", {
      method: "POST",
      body: JSON.stringify({
        code: room.code,
        playerId: you.id
      })
    });
    if (!result.ok) {
      pushToast(result.message, "error");
      return;
    }
    applyRoomPayload(result.data);
  }, [applyRoomPayload, pushToast, requestApi, room, you]);

  const tapLetter = (index: number) => {
    if (!room || room.status !== "playing") return;
    if (selectedIndices.includes(index)) return;
    setSelectedIndices((prev) => [...prev, index]);
  };

  const undoLast = () => {
    setSelectedIndices((prev) => prev.slice(0, -1));
  };

  const clearSelection = () => {
    setSelectedIndices([]);
  };

  const submitWord = () => {
    if (!room || room.status !== "playing") return;
    const word = currentWord.toLowerCase();
    if (word.length < 3) {
      setSelectedIndices([]);
      pushToast("Words must be at least 3 letters.", "error");
      return;
    }
    if (myPlayer?.words.some((entry) => entry.text === word)) {
      setSelectedIndices([]);
      pushToast("You already found that word.", "error");
      return;
    }
    void submitCurrentWord(word);
  };

  const copyCode = async () => {
    if (!room) return;
    try {
      await navigator.clipboard.writeText(room.code);
      pushToast("Room code copied.", "success");
    } catch {
      pushToast("Could not copy room code.", "error");
    }
  };

  const rematch = () => {
    void startRound();
  };

  const exitRoom = async () => {
    if (room && you) {
      await requestApi<{ ok: true }>("/api/room/leave", {
        method: "POST",
        body: JSON.stringify({
          code: room.code,
          playerId: you.id
        })
      });
    }
    clearSession();
    setRoom(null);
    setYou(null);
    setSelectedIndices([]);
    setRoundAllValidWords([]);
  };

  return (
    <main className="mx-auto min-h-screen w-full max-w-6xl px-4 py-8 md:px-8">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="font-heading bg-gradient-to-r from-brand-600 to-indigo-400 bg-clip-text text-3xl font-extrabold tracking-tight text-transparent md:text-4xl">Anagram</h1>
          <p className="mt-0.5 text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">Arena</p>
        </div>
        <button
          type="button"
          onClick={() => setShowRulesModal(true)}
          className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-brand-200 bg-brand-50 text-brand-600 transition hover:bg-brand-100"
          aria-label="Game rules"
        >
          <QuestionIcon />
        </button>
      </div>

      <AnimatePresence mode="wait">
        {!room && (
          <motion.section
            key="landing"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="panel-glass grid gap-6 rounded-2xl p-5 md:grid-cols-2 md:p-8"
          >
            <div className="space-y-4">
              <p className="inline-flex items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs font-bold uppercase tracking-[0.08em] text-brand-600">
                <span className="h-1.5 w-1.5 rounded-full bg-brand-500" />
                Two Player
              </p>
              <h2 className="font-heading text-[clamp(1.1rem,3vw,1.9rem)] font-extrabold leading-tight text-slate-900">
                60 seconds.<br />6 letters.<br />One winner.
              </h2>
              <p className="text-sm leading-relaxed text-slate-500">
                Create a room, share the 6-digit code, and start when both players are ready.
              </p>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <label className="mb-2 block text-xs font-bold uppercase tracking-[0.14em] text-slate-400">Your Name</label>
                <input
                  value={nameInput}
                  maxLength={24}
                  onChange={(event) => setNameInput(event.target.value)}
                  placeholder="Player name"
                  className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium outline-none ring-brand-300 transition focus:border-brand-400 focus:ring-2"
                />
              </div>
              <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
                <StatusDot state={connectionState} />
                <span className={connectionState === "online" ? "text-emerald-600" : connectionState === "connecting" ? "text-amber-500" : "text-rose-500"}>
                  Server {connectionLabel}
                </span>
              </div>
            </div>

            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-tile">
                <h3 className="font-heading text-xl font-bold text-slate-900">Create Room</h3>
                <p className="mt-1 text-sm text-slate-500">Generate a 6-digit code instantly.</p>
                <div className="mt-4 inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                  {(Object.keys(DIFFICULTY_LABELS) as DifficultyMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setSelectedMode(mode)}
                      className={`rounded-lg px-3.5 py-1.5 text-xs font-bold uppercase tracking-[0.08em] transition ${
                        selectedMode === mode
                          ? "bg-brand-600 text-white shadow-sm"
                          : "text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      {DIFFICULTY_LABELS[mode]}
                    </button>
                  ))}
                </div>
                <button
                  onClick={createRoom}
                  className="pill mt-4 w-full pill-primary py-3 text-sm"
                >
                  Create Room
                </button>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-tile">
                <h3 className="font-heading text-xl font-bold text-slate-900">Join Room</h3>
                <p className="mt-1 text-sm text-slate-500">Enter your friend&apos;s code.</p>
                <input
                  value={joinCodeInput}
                  onChange={(event) => setJoinCodeInput(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="6-digit code"
                  className="mt-4 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-semibold tracking-[0.24em] outline-none ring-brand-300 transition focus:border-brand-400 focus:ring-2"
                />
                <button
                  onClick={joinRoom}
                  className="pill mt-3 w-full pill-secondary py-3 text-sm"
                >
                  Join Room
                </button>
              </div>
            </div>
          </motion.section>
        )}

        {room && (room.status === "waiting" || room.status === "ready") && (
          <motion.section
            key="lobby"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="panel-glass rounded-2xl p-5 md:p-8"
          >
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.14em] text-slate-400">Room Code</p>
                <p className="font-heading mt-1 text-4xl font-extrabold tracking-[0.18em] text-brand-600">{room.code}</p>
                <span className={`mt-2 inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.1em] ${
                  room.mode === "easy" ? "border-emerald-200 bg-emerald-50 text-emerald-700" :
                  room.mode === "medium" ? "border-amber-200 bg-amber-50 text-amber-700" :
                  "border-rose-200 bg-rose-50 text-rose-700"
                }`}>{DIFFICULTY_LABELS[room.mode]}</span>
              </div>
              <button onClick={copyCode} className="pill pill-secondary gap-1.5">
                Copy Code
              </button>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {[0, 1].map((index) => {
                const player = room.players[index];
                const isHost = player?.id === room.hostId;
                const isConnected = player?.connected;
                return (
                  <div key={index} className={`rounded-xl border p-4 transition ${
                    player && isConnected
                      ? "border-emerald-200 bg-emerald-50"
                      : player
                        ? "border-rose-200 bg-rose-50"
                        : "border-dashed border-slate-300 bg-slate-50"
                  }`}>
                    <div className="flex items-center justify-between">
                      <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-400">
                        Player {index + 1}
                      </p>
                      {isHost && (
                        <span className="rounded-full bg-brand-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-600">Host</span>
                      )}
                    </div>
                    <p className={`mt-1 text-lg font-bold ${player ? "text-slate-800" : "text-slate-300"}`}>
                      {player?.name ?? "Waiting..."}
                    </p>
                    <div className="mt-2 flex items-center gap-2 text-xs font-semibold">
                      <StatusDot state={player ? (isConnected ? "online" : "offline") : "offline"} />
                      <span className={player && isConnected ? "text-emerald-600" : player ? "text-rose-500" : "text-slate-400"}>
                        {player ? (isConnected ? "Ready" : "Disconnected") : "Not joined yet"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-6 flex flex-wrap gap-3">
              <button
                onClick={startRound}
                disabled={!canStart}
                className="pill pill-primary rounded-xl px-6 py-3 text-base disabled:cursor-not-allowed disabled:opacity-40"
              >
                Start Round
              </button>
              <button onClick={exitRoom} className="pill pill-secondary rounded-xl px-6 py-3">
                Exit
              </button>
            </div>
            <p className="mt-4 text-sm text-slate-500">
              {canStart
                ? "Both players are ready — start the round!"
                : room.players.length < 2 || room.players.some((player) => !player.connected)
                  ? "Waiting for both players to connect. Share this code to invite."
                  : "Waiting for the host to start the round."}
            </p>
          </motion.section>
        )}

        {room && room.status === "playing" && (
          <motion.section
            key="playing"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="grid gap-4 lg:grid-cols-[1.1fr_0.9fr]"
          >
            <div className="panel-glass rounded-2xl p-4 md:p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="rounded-xl border border-brand-100 bg-brand-50 px-4 py-2">
                  <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-brand-400">Room</p>
                  <p className="font-heading text-lg font-extrabold tracking-[0.14em] text-brand-700">{room.code}</p>
                  <span className={`inline-block text-[10px] font-bold uppercase tracking-wide ${
                    room.mode === "easy" ? "text-emerald-600" :
                    room.mode === "medium" ? "text-amber-600" :
                    "text-rose-600"
                  }`}>{DIFFICULTY_LABELS[room.mode]}</span>
                </div>
                <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                  <StatusDot state={connectionState} />
                  <span className={`text-xs font-semibold ${connectionState === "online" ? "text-emerald-600" : connectionState === "connecting" ? "text-amber-500" : "text-rose-500"}`}>{connectionLabel}</span>
                </div>
              </div>

              {disconnectRemainingSec > 0 && (
                <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
                  ⚠️ Opponent disconnected — waiting {disconnectRemainingSec}s...
                </div>
              )}

              <div className="mb-5 flex items-center gap-4">
                <TimerRing remainingMs={remainingMs} durationSec={room.durationSec} />
                <div className="grid flex-1 grid-cols-2 gap-2">
                  <ScoreCard title="You" score={myPlayer?.score ?? 0} words={myPlayer?.words.length ?? 0} isYou />
                  <ScoreCard title={opponentPlayer?.name ?? "Opponent"} score={opponentPlayer?.score ?? 0} words={opponentPlayer?.words.length ?? 0} />
                </div>
              </div>

              <div className="grid grid-cols-6 gap-2">
                {room.letters.map((letter, index) => {
                  const used = selectedIndices.includes(index);
                  const selectionPos = selectedIndices.indexOf(index);
                  return (
                    <button
                      key={`${letter}-${index}`}
                      onClick={() => tapLetter(index)}
                      disabled={used}
                      className={`tile-tap relative flex h-16 items-center justify-center rounded-xl border-2 text-2xl font-extrabold uppercase shadow-tile ${
                        used
                          ? "border-brand-300 bg-brand-100 text-brand-400 opacity-60 cursor-not-allowed"
                          : "border-slate-200 bg-white text-slate-900"
                      }`}
                    >
                      {letter}
                      {used && selectionPos >= 0 && (
                        <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-brand-600 text-[9px] font-bold text-white">
                          {selectionPos + 1}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className={`mt-4 rounded-xl border p-4 transition ${
                currentWord.length >= 3
                  ? "border-brand-200 bg-brand-50"
                  : "border-slate-200 bg-slate-50"
              }`}>
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-400">Current Word</p>
                <p className={`font-heading text-3xl font-extrabold tracking-[0.12em] ${currentWord.length >= 3 ? "text-brand-700" : "text-slate-300"}`}>
                  {currentWord || "—"}
                </p>
                <p className={`mt-0.5 text-xs font-medium ${currentWord.length >= 3 ? "text-brand-500" : "text-slate-400"}`}>
                  {currentWord.length > 0
                    ? `${currentWord.length} letters · ${pointsForLength(currentWord.length)} pts`
                    : "Tap letters to build a word"}
                </p>
              </div>

              <div className="relative mt-3 grid grid-cols-3 gap-2">
                <button onClick={undoLast} className="pill pill-secondary rounded-xl py-3 text-sm font-semibold">
                  ← Back
                </button>
                <button onClick={clearSelection} className="pill pill-secondary rounded-xl py-3 text-sm font-semibold">
                  Clear
                </button>
                <button
                  onClick={submitWord}
                  disabled={submitDisabled}
                  className="pill pill-primary rounded-xl py-3 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Submit
                </button>

                <div className="pointer-events-none absolute inset-0">
                  {burstIds.map((id) => (
                    <ConfettiBurst key={id} seed={id} />
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="panel-glass rounded-2xl p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-heading text-lg font-bold text-slate-900">Your Words</h3>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-500">
                      <input
                        type="checkbox"
                        checked={soundEnabled}
                        onChange={(event) => setSoundEnabled(event.target.checked)}
                        className="h-4 w-4 rounded border-slate-300"
                      />
                      Sound
                    </label>
                  </div>
                </div>
                <p className="mb-3 inline-flex items-center gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-500">
                  <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
                  Opponent: {opponentPlayer?.words.length ?? 0} {(opponentPlayer?.words.length ?? 0) === 1 ? "word" : "words"}
                </p>
                <WordList entries={myPlayer?.words ?? []} emptyLabel="No words yet" />
              </div>
            </div>
          </motion.section>
        )}

        {room && room.status === "finished" && (
          <motion.section
            key="finished"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="panel-glass rounded-2xl p-5 md:p-8"
          >
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-400">Round Complete</p>
                <h2 className="font-heading mt-1 text-3xl font-extrabold text-slate-900">
                  {myPlayer && opponentPlayer
                    ? myPlayer.score === opponentPlayer.score
                      ? "🤝 It’s a tie!"
                      : myPlayer.score > opponentPlayer.score
                        ? "🎉 You win!"
                        : `${opponentPlayer.name} wins!`
                    : "Results"}
                </h2>
              </div>
              <div className="rounded-xl border border-brand-100 bg-brand-50 px-4 py-2 text-right">
                <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-brand-400">Room</p>
                <p className="font-heading text-lg font-extrabold tracking-[0.14em] text-brand-700">{room.code}</p>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <ResultCard
                label="You"
                score={myPlayer?.score ?? 0}
                words={myPlayer?.words.length ?? 0}
                longest={myPlayer?.longestWord ?? ""}
                isWinner={Boolean(myPlayer && opponentPlayer && myPlayer.score > opponentPlayer.score)}
              />
              <ResultCard
                label={opponentPlayer?.name ?? "Opponent"}
                score={opponentPlayer?.score ?? 0}
                words={opponentPlayer?.words.length ?? 0}
                longest=""
                isWinner={Boolean(myPlayer && opponentPlayer && opponentPlayer.score > myPlayer.score)}
              />
            </div>

            <div className="mt-5 grid gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <h3 className="mb-3 font-heading text-base font-bold text-slate-800">Your Words</h3>
                <WordList entries={myPlayer?.words ?? []} emptyLabel="No words found" />
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <h3 className="mb-3 font-heading text-base font-bold text-slate-800">Opponent Words</h3>
                <WordList entries={opponentPlayer?.words ?? []} emptyLabel="No words found" />
              </div>
            </div>

            <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
              <div className="mb-3 flex items-center gap-2">
                <h3 className="font-heading text-base font-bold text-slate-800">All Possible Words</h3>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-500">{roundAllValidWords.length}</span>
              </div>
              <PossibleWordsList words={roundAllValidWords} />
            </div>

            <div className="mt-6 flex flex-wrap gap-3">
              <button
                onClick={rematch}
                disabled={!isHost}
                className="pill pill-primary rounded-xl px-6 py-3 text-base font-bold disabled:cursor-not-allowed disabled:opacity-40"
              >
                Rematch
              </button>
              <button
                onClick={() => {
                  void exitRoom();
                }}
                className="pill pill-secondary rounded-xl px-6 py-3 text-base"
              >
                Exit to Home
              </button>
            </div>
            {!isHost && <p className="mt-3 text-sm text-slate-400">Only the host can start a rematch.</p>}
          </motion.section>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showRulesModal && (
          <motion.div
            key="rules-modal"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/40 p-4"
            onClick={() => setShowRulesModal(false)}
          >
            <motion.section
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: 0.16 }}
              className="mx-auto mt-16 w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-soft md:mt-24"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mb-5">
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-brand-500">Quick Guide</p>
                <h2 className="font-heading mt-1 text-2xl font-extrabold text-slate-900">How to Play</h2>
              </div>
              <ul className="space-y-3">
                {[
                  ["🔤", "You get 6 letters and 60 seconds"],
                  ["👆", "Tap letters in order to build a word, then press Submit"],
                  ["📏", "Words must be at least 3 letters long and valid"],
                  ["🚫", "You can't score the same word twice"],
                  ["⭐", "Longer words score more points (3→1pt, 4→2pt, 5→4pt, 6→7pt)"],
                  ["⏱️", "Round ends at 0 seconds or when all valid words are found"],
                ].map(([icon, text]) => (
                  <li key={text as string} className="flex items-start gap-3 rounded-xl bg-slate-50 px-3 py-2.5 text-sm text-slate-700">
                    <span className="shrink-0 text-base">{icon}</span>
                    <span>{text}</span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => setShowRulesModal(false)}
                className="pill pill-primary mt-5 w-full py-3 text-sm font-bold"
              >
                Got it!
              </button>
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            className={`fixed bottom-5 left-1/2 z-40 flex w-[min(92vw,460px)] -translate-x-1/2 items-center gap-3 rounded-2xl border px-4 py-3 text-sm font-semibold shadow-soft ${
              toast.kind === "success"
                ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                : toast.kind === "error"
                  ? "border-rose-300 bg-rose-50 text-rose-900"
                  : "border-brand-200 bg-brand-50 text-brand-900"
            }`}
          >
            <span className="shrink-0 text-base">
              {toast.kind === "success" ? "✓" : toast.kind === "error" ? "✕" : "ℹ"}
            </span>
            {toast.text}
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}

function TimerRing({ remainingMs, durationSec }: { remainingMs: number; durationSec: number }) {
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  const progress = durationSec <= 0 ? 0 : Math.max(0, Math.min(1, remainingMs / (durationSec * 1000)));
  const offset = circumference * (1 - progress);
  const remainingSeconds = Math.ceil(remainingMs / 1000);
  const isUrgent = remainingMs <= 10000 && remainingMs > 0;
  const isWarning = remainingMs <= 30000 && remainingMs > 10000;
  const timerColor = isUrgent ? "#ef4444" : isWarning ? "#f59e0b" : "#6366f1";
  const trackColor = isUrgent ? "rgba(239,68,68,0.12)" : isWarning ? "rgba(245,158,11,0.12)" : "rgba(99,102,241,0.12)";
  const textColor = isUrgent ? "text-rose-600" : isWarning ? "text-amber-600" : "text-slate-900";

  return (
    <div className={`flex h-28 w-28 items-center justify-center rounded-3xl border p-2 shadow-tile ${
      isUrgent ? "border-rose-200 bg-rose-50" : isWarning ? "border-amber-200 bg-amber-50" : "border-brand-100 bg-brand-50"
    } ${isUrgent ? "timer-urgent" : ""}`}>
      <div className="relative h-24 w-24">
        <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
          <circle cx="50" cy="50" r={radius} strokeWidth="8" stroke={trackColor} fill="none" />
          <circle
            cx="50"
            cy="50"
            r={radius}
            strokeWidth="8"
            stroke={timerColor}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            fill="none"
            style={{ transition: "stroke-dashoffset 0.5s linear, stroke 0.5s ease" }}
          />
        </svg>
        <div className="ring-value absolute inset-0 grid place-items-center">
          <span className={`font-heading text-2xl font-bold tabular-nums ${textColor}`}>{Math.max(0, remainingSeconds)}</span>
        </div>
      </div>
    </div>
  );
}

function ScoreCard({ title, score, words, isYou }: { title: string; score: number; words: number; isYou?: boolean }) {
  return (
    <div className={`rounded-xl border px-3 py-2.5 ${
      isYou
        ? "border-brand-200 bg-brand-50"
        : "border-slate-200 bg-white"
    }`}>
      <p className={`truncate text-[11px] font-semibold uppercase tracking-[0.11em] ${isYou ? "text-brand-600" : "text-slate-500"}`}>{title}</p>
      <p className={`text-2xl font-bold tabular-nums ${isYou ? "text-brand-700" : "text-slate-900"}`}>{score}</p>
      <p className="text-xs text-slate-500">{words} {words === 1 ? "word" : "words"}</p>
    </div>
  );
}

function WordList({
  entries,
  emptyLabel
}: {
  entries: Array<{ text: string; points: number }>;
  emptyLabel: string;
}) {
  if (entries.length === 0) {
    return <p className="text-sm italic text-slate-400">{emptyLabel}</p>;
  }
  return (
    <ul className="max-h-56 space-y-1.5 overflow-auto pr-1">
      {entries.map((entry) => (
        <li key={entry.text} className="animate-pop-in flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-sm">
          <span className="font-bold uppercase tracking-[0.1em] text-slate-800">{entry.text}</span>
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
            entry.points >= 7
              ? "bg-brand-100 text-brand-700"
              : entry.points >= 4
                ? "bg-emerald-100 text-emerald-700"
                : entry.points >= 2
                  ? "bg-amber-100 text-amber-700"
                  : "bg-slate-200 text-slate-600"
          }`}>+{entry.points}</span>
        </li>
      ))}
    </ul>
  );
}

function PossibleWordsList({ words }: { words: string[] }) {
  if (words.length === 0) {
    return <p className="text-sm italic text-slate-400">No list available.</p>;
  }
  return (
    <div className="max-h-56 overflow-auto pr-1">
      <div className="flex flex-wrap gap-1.5">
        {words.map((word) => (
          <span
            key={word}
            className={`rounded-full border px-3 py-1 text-xs font-bold uppercase tracking-[0.08em] ${
              word.length >= 6
                ? "border-brand-200 bg-brand-50 text-brand-700"
                : word.length >= 5
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : word.length >= 4
                    ? "border-amber-200 bg-amber-50 text-amber-700"
                    : "border-slate-200 bg-slate-50 text-slate-600"
            }`}
          >
            {word}
          </span>
        ))}
      </div>
    </div>
  );
}

function ResultCard({ label, score, words, longest, isWinner }: { label: string; score: number; words: number; longest: string; isWinner?: boolean }) {
  return (
    <div className={`rounded-xl border p-4 ${
      isWinner
        ? "winner-card border-brand-300 bg-gradient-to-br from-brand-50 to-indigo-100"
        : "border-slate-200 bg-white"
    }`}>
      <div className="flex items-center gap-2">
        {isWinner && <span className="text-lg" role="img" aria-label="trophy">🏆</span>}
        <p className={`text-xs font-semibold uppercase tracking-[0.12em] ${isWinner ? "text-brand-600" : "text-slate-500"}`}>{label}</p>
      </div>
      <p className={`mt-1 text-4xl font-bold tabular-nums ${isWinner ? "text-brand-700" : "text-slate-900"}`}>{score}</p>
      <p className={`mt-0.5 text-sm ${isWinner ? "text-brand-600" : "text-slate-600"}`}>
        {longest ? `${words} words · longest ${longest.toUpperCase()}` : `${words} words`}
      </p>
    </div>
  );
}

function QuestionIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9a2.5 2.5 0 1 1 4.5 1.5c-.8.8-1.6 1.2-1.6 2.5" />
      <circle cx="12" cy="17.2" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

function StatusDot({ state }: { state: "online" | "offline" | "connecting" }) {
  return (
    <span
      className={`inline-block h-2.5 w-2.5 rounded-full ${
        state === "online"
          ? "bg-emerald-500"
          : state === "connecting"
            ? "animate-pulse bg-amber-400"
            : "bg-rose-500"
      }`}
    />
  );
}

function ConfettiBurst({ seed }: { seed: number }) {
  const colors = ["#6366f1", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#06b6d4", "#f97316"];
  const dots = Array.from({ length: 10 }, (_, index) => {
    const angle = (Math.PI * 2 * index) / 10 + (seed % 10) * 0.1;
    const radius = 36 + (index % 3) * 10;
    const dx = Math.cos(angle) * radius;
    const dy = Math.sin(angle) * (radius * 0.65);
    return {
      dx,
      dy,
      color: colors[(seed + index) % colors.length],
      size: index % 3 === 0 ? 10 : 7
    };
  });

  return (
    <>
      {dots.map((dot, index) => (
        <span
          key={`${seed}-${index}`}
          className="confetti-dot absolute rounded-full"
          style={{
            left: `calc(50% + ${dot.dx}px)`,
            top: `calc(50% + ${dot.dy}px)`,
            width: dot.size,
            height: dot.size,
            backgroundColor: dot.color,
            transform: "translate(-50%, -50%)"
          }}
        />
      ))}
    </>
  );
}
