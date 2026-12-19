"use client";

import { useEffect, useRef, useState } from "react";
import Markdown from "@/app/portfolio/_components/Markdown";
import type { DeskChat, DeskChatTurn, DeskStocks } from "@/lib/desk/types";
import { ListCard } from "./OrderList";
import { refresh, send, useData } from "./store";
import { Sources } from "./ui";

const EXAMPLES = [
  { label: "Paste a list of buys", fill: "Buy these in dollars during market hours:\nVT 5\nMSFT 1\nthen the rest of my cash to VGT" },
  { label: "What should I add this week?" },
  { label: "What is my biggest risk right now?" },
  { label: "What moved crypto this week?" },
];

type Sent = { ok: true; chat: DeskChat } | { ok: false; message?: string };

/**
 * One saved conversation with Claude. It reads the portfolio, and checks order lists
 * that only the owner's Confirm sends. `chatId` null is a new chat, saved on its first answer.
 */
export default function Conversation({ chatId, enabled, onSaved }: { chatId: string | null; enabled: boolean; onSaved: (chat: DeskChat) => void }) {
  const saved = useData<{ chat: DeskChat | null }>(chatId ? `chats?id=${chatId}` : null);
  const [fresh, setFresh] = useState<DeskChat | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [problem, setProblem] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  // Often enough that a list's card keeps up while it is being sent.
  const stocks = useData<DeskStocks>("stocks", 20_000);
  const run = stocks.data?.orderList ?? null;
  const orders = stocks.data?.orderListOrders ?? [];

  const chat = fresh && fresh.id === chatId ? fresh : saved.data?.chat ?? null;
  const gone = chatId != null && saved.data != null && saved.data.chat == null && !(fresh && fresh.id === chatId);
  const turns: DeskChatTurn[] = [...(chatId ? chat?.turns ?? [] : []), ...(pending ? [{ role: "user" as const, text: pending }] : [])];
  const newest = turns.findLastIndex((t) => t.list);
  // A list still being sent shows here even when the chat it came from isn't open.
  const orphan = run && run.finishedAt == null && !turns.some((t) => t.list?.id === run.id) ? run : null;

  useEffect(() => { if (turns.length > 0) end.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [turns.length]);

  const ask = async (q: string) => {
    const text = q.trim();
    if (!text || pending) return;
    setPending(text);
    setQuestion("");
    setProblem("");
    const r = (await send("act/chat-send", { id: chatId ?? "", question: text })) as Sent;
    setPending(null);
    if (r.ok) {
      setFresh(r.chat);
      refresh("chats");
      return onSaved(r.chat);
    }
    // Put the question back, so it can be tried again.
    setQuestion(text);
    setProblem(r.message ?? "That didn't work. Try again.");
  };

  return (
    <>
      <div className="dk-chat-log" aria-live="polite">
        <div className="dk-chat-col">
          {orphan && <ListCard run={orphan} orders={orders} />}
          {gone && <p className="dk-warn">This chat has been deleted. Start a new one.</p>}
          {turns.length === 0 && !gone && (chatId == null || saved.data) && (
            <div className="dk-chat-empty">
              <h1 className="dk-say">Ask Claude about your money</h1>
              <p className="dk-soft">It reads your holdings, cash, dip scores, risk, journal and the news, and explains with sources. Paste US stocks and ETFs with dollar amounts and it checks them with Schwab: nothing is bought until you press Confirm under the list.</p>
              {!enabled && <p className="dk-warn">Claude isn&apos;t connected yet.</p>}
              {enabled && (
                <div className="dk-chat-examples">
                  {EXAMPLES.map((e) => (
                    <button key={e.label} type="button" className="dk-option dk-left" onClick={() => (e.fill ? (setQuestion(e.fill), box.current?.focus()) : void ask(e.label))}>{e.label}</button>
                  ))}
                </div>
              )}
            </div>
          )}
          {chatId && !saved.data && !fresh && <p className="dk-soft">Loading the chat…</p>}
          {turns.map((t, i) => t.role === "user" ? (
            <p key={i} className="dk-msg-me">{t.text}</p>
          ) : (
            <div key={i} className="dk-msg-ai">
              <span className="dk-avatar" aria-hidden="true">C</span>
              <div className="dk-msg-body">
                <Markdown text={t.text} />
                <Sources from={t.sources} />
                {t.list && <ListCard draft={t.list} run={run} orders={orders} latest={newest === i} />}
              </div>
            </div>
          ))}
          {pending && <div className="dk-msg-ai"><span className="dk-avatar" aria-hidden="true">C</span><p className="dk-soft">Thinking. Checking a list with Schwab can take a minute.</p></div>}
          {problem && <p className="dk-warn">{problem}</p>}
          <div ref={end} />
        </div>
      </div>
      <form className="dk-compose" onSubmit={(e) => { e.preventDefault(); void ask(question); }}>
        <div className="dk-chat-col">
          <label htmlFor="dk-ask" className="dk-hide">Message Claude</label>
          <textarea id="dk-ask" ref={box} placeholder="Ask anything, or paste a list of buys: one ticker and dollar amount per line" maxLength={2000} value={question} disabled={!enabled || pending != null || gone}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(question); } }} />
          <div className="dk-compose-row">
            <span className="dk-soft dk-small">Enter sends · Shift+Enter for a new line · Claude can&apos;t buy anything without your Confirm</span>
            <button className="dk-primary" disabled={!enabled || pending != null || gone || !question.trim()}>Send</button>
          </div>
        </div>
      </form>
    </>
  );
}
