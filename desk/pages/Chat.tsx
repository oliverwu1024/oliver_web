import type { DeskBriefs, DeskChat, DeskChatLine, DeskChats } from "@/lib/desk/types";
import Conversation from "../AskClaude";
import { useNow } from "../OrderList";
import { go, href, refresh, send, useData, useQuery } from "../store";
import { Ask, Go } from "../ui";

const HOUR = 3_600_000;

function left(expiresAt: number, now: number) {
  const h = Math.max(0, (expiresAt - now) / HOUR);
  return h < 1 ? "gone within the hour" : `gone in ${Math.floor(h)} h`;
}

function ago(t: number, now: number) {
  const m = Math.max(0, Math.round((now - t) / 60_000));
  if (m < 60) return m <= 1 ? "just now" : `${m} min ago`;
  if (m < 24 * 60) return `${Math.round(m / 60)} h ago`;
  return new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

/** The saved chats, newest first: the ones with orders, which only the owner deletes, then the rest. */
function ChatList({ chats, open, now }: { chats: DeskChatLine[]; open: string | null; now: number }) {
  const ordered = chats.filter((c) => c.ordered);
  const other = chats.filter((c) => !c.ordered);
  const item = (c: DeskChatLine) => (
    <li key={c.id} className={c.id === open ? "dk-chat-item dk-on" : "dk-chat-item"}>
      <Go to={href({ page: "chat", c: c.id })} className="dk-chat-link">
        <span className="dk-chat-title">{c.title}</span>
        <span className="dk-soft dk-small">
          {c.ordered ? (c.locked ? "Orders still going · can't delete yet" : `Orders done · ${ago(c.updatedAt, now)}`) : `${ago(c.createdAt, now)} · ${left(c.expiresAt!, now)}`}
        </span>
      </Go>
      {c.locked ? (
        <span className="dk-chat-del dk-soft" title="You can delete it once every order is done" aria-label={`Can't delete ${c.title} until its orders are done`}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="3.5" y="7" width="9" height="6.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg>
        </span>
      ) : (
        <span className="dk-chat-del">
          <Ask what={`Delete the chat ${c.title}`} label="Delete" yes="Yes, delete it" run={async () => {
            const r = await send("act/chat-delete", { id: c.id });
            if (r.ok) {
              refresh("chats");
              if (c.id === open) go(href({ page: "chat" }), true);
            }
            return r;
          }} />
        </span>
      )}
    </li>
  );
  return (
    <>
      {ordered.length > 0 && <><h2 className="dk-chat-group">With orders · kept until you delete them</h2><ul className="dk-chat-items">{ordered.map(item)}</ul></>}
      <h2 className="dk-chat-group">Other chats · deleted after 12 hours</h2>
      {other.length ? <ul className="dk-chat-items">{other.map(item)}</ul> : <p className="dk-soft dk-small">None yet.</p>}
    </>
  );
}

/** Talking to Claude about the portfolio, and order lists, in saved chats. */
export default function Chat() {
  const q = useQuery();
  const open = q.get("c");
  const briefs = useData<DeskBriefs>("briefs");
  const list = useData<DeskChats>("chats", 60_000);
  const now = useNow(60_000);
  const chats = list.data?.chats ?? [];
  const saved = (c: DeskChat) => { if (c.id !== open) go(href({ page: "chat", c: c.id }), true); };
  const start = <Go to={href({ page: "chat" })} className="dk-primary dk-chat-new">New chat</Go>;
  return (
    <div className="dk-chat dk-chat-with-side">
      <aside className="dk-chat-side" aria-label="Chats">
        {start}
        <ChatList chats={chats} open={open} now={now} />
      </aside>
      <main className="dk-chat-main">
        <details className="dk-chat-switch">
          <summary>Chats ({chats.length})</summary>
          {start}
          <ChatList chats={chats} open={open} now={now} />
        </details>
        {briefs.data ? <Conversation chatId={open} enabled={briefs.data.ai} onSaved={saved} /> : <p className="dk-soft dk-chat-col">Loading…</p>}
      </main>
    </div>
  );
}
