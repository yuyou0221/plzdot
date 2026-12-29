"use client";

import { newRequestId } from "./request-id";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { BellRing, CalendarCheck, X } from "lucide-react";
import { canEditOperations, type AuthUser } from "@/lib/auth/permissions";
import { taskKey, type FollowUp, type FollowUpInfo } from "@/lib/guide-followup-types";

type Target = { projectId: string; taskNo: number; label: string; finished: boolean };
type Project = { id: string; code: string; name: string; tasks: {
  no: number; name: string; owner: string; assignedId?: string; status: string;
  actualFinish?: string; review?: { due?: string; feedback?: string; target?: string } | null;
}[] };
type Context = {
  byTask: Map<string, FollowUp>; open: (target: Target) => void;
  user: AuthUser;
};
const Context = createContext<Context | null>(null);
const api = "/api/product-guide/follow-ups";

export function FollowProvider({ info, user, children }: { info: FollowUpInfo; user: AuthUser; children: ReactNode }) {
  const [target, setTarget] = useState<Target>();
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState<FollowUp[]>([]);
  const router = useRouter();
  const byTask = useMemo(() => {
    const map = new Map<string, FollowUp>();
    for (const row of [...info.items, ...saved]) {
      const key = taskKey(row.projectId, row.taskNo);
      if ((map.get(key)?.time ?? "") < row.time) map.set(key, row);
    }
    return map;
  }, [info, saved]);
  function remember(row: FollowUp) {
    setSaved(prev => [...prev.filter(e => e.projectId !== row.projectId || e.taskNo !== row.taskNo), row]);
  }
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 4000);
    return () => window.clearTimeout(timer);
  }, [message]);
  return <Context.Provider value={{ byTask, user, open: setTarget }}>
    {children}
    {target && <FollowDialog target={target} people={info.people} user={user} remember={remember}
      close={() => setTarget(undefined)} saved={(row) => {
        remember(row);
        setTarget(undefined);
        setMessage(row.closed ? "跟进已办结，任务状态保持不变。" : "已保存跟进 · " + row.owner + " · " + row.due);
        router.refresh();
      }}/>}
    {message && <div role="status" className="follow-toast">{message}</div>}
  </Context.Provider>;
}

export function FollowButton({ target }: { target: Target }) {
  const ctx = useContext(Context);
  if (!ctx) return null;
  const row = ctx.byTask.get(taskKey(target.projectId, target.taskNo));
  if (target.finished && !row) return null;
  return <div className="follow-entry">
    <div>{row && !row.closed ? <><b>{row.owner} · {row.due} 复查</b><p>{row.note}</p></>
      : row ? "上次跟进已办结 · " + row.author : "需要再确认进度或等反馈？"}</div>
    <button type="button" className="action-quiet" onClick={() => ctx.open(target)}>
      <BellRing size={16} />{row ? "查看跟进" : "安排跟进"}
    </button>
  </div>;
}

function FollowDialog({ target, user, people, remember, close, saved }: {
  target: Target; user: AuthUser; people: FollowUpInfo["people"];
  remember: (row: FollowUp) => void; close: () => void; saved: (row: FollowUp) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [history, setHistory] = useState<FollowUp[]>();
  const [ownerId, setOwner] = useState(user.id);
  const [due, setDue] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const latest = history?.[0];
  const current = latest && !latest.closed ? latest : undefined;
  const manager = canEditOperations(user);
  const canWrite = manager || !current || current.ownerId === user.id;
  const dirty = Boolean(history && (result || note !== (current?.note ?? "") || due !== (current?.due ?? "") ||
    ownerId !== (current?.ownerId ?? user.id)));
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams({ project: target.projectId, task: String(target.taskNo) });
    void fetch(api + "?" + params, { cache: "no-store", signal: abort.signal }).then(async r => {
      if (!r.ok) throw new Error();
      const rows: FollowUp[] = await r.json();
      if (abort.signal.aborted) return;
      const active = rows[0] && !rows[0].closed ? rows[0] : undefined;
      setOwner(active?.ownerId ?? user.id);
      setDue(active?.due ?? "");
      setNote(active?.note ?? "");
      setResult("");
      setHistory(rows);
    }).catch(() => { if (!abort.signal.aborted) setError("未能载入最新跟进，请重试。"); });
    return () => abort.abort();
  }, [target, user.id, attempt]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy, dirty]);
  function dismiss() {
    if (busy || (dirty && !window.confirm("放弃尚未保存的跟进内容？"))) return;
    if (latest) remember(latest);
    close();
  }
  async function submit(action: "save" | "close") {
    if (busy || stale || !history) return;
    if (action === "close" && !result.trim()) return setError("请输入办结结果。");
    if (action === "save" && result.trim()) return setError("已填写办结结果，请清空后保存修改，或选择办结跟进。");
    if (action === "close" && current && (note !== current.note || ownerId !== current.ownerId || due !== current.due)) {
      return setError("跟进资料有未保存的改动，请先保存修改或还原后再办结。");
    }
    setBusy(true);
    setError("");
    try {
      const r = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: target.projectId, taskNo: target.taskNo,
          ownerId, due, note: action === "close" ? result : note, action,
          token: newRequestId(), version: latest?.id ?? "" }),
      });
      const data = await r.json();
      if (!r.ok) {
        setStale(r.status === 409 || r.status >= 500);
        return setError(data.message ?? "保存失败，请重新载入。");
      }
      saved(data);
    } catch { setStale(true); setError("结果尚未确认，请重新载入核对。"); }
    finally { setBusy(false); }
  }
  return <dialog ref={ref} aria-labelledby="follow-dialog-title" className="follow-dialog"
    onCancel={e => { e.preventDefault(); dismiss(); }}>
    <header><div><h2 id="follow-dialog-title">{current ? "处理跟进" : "任务跟进"}</h2><p>{target.label}</p></div>
      <button type="button" aria-label="关闭跟进" disabled={busy} onClick={dismiss}><X size={22}/></button></header>
    <div className="follow-body">
      {!history && !error && <p role="status">正在核对记录…</p>}
      {history && <fieldset disabled={busy || stale} className="grid min-w-0 gap-3">
        <p className="text-sm text-slate-600">团队内可见，仅在平台提醒。跟进不会改变任务负责人、审批结果或排期。</p>
        {!canWrite && <p className="text-sm">由 {current?.owner} 跟进，仅跟进人或管理者可处理。</p>}
        {canWrite && !target.finished && <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>跟进人<select aria-label="跟进人" value={ownerId} disabled={!manager} onChange={e => setOwner(e.target.value)}>
              {people.map(person => <option key={person.id} value={person.id}>{person.name}{person.id === user.id ? "（我）" :
                person.roleTitle ? " · " + person.roleTitle : ""}</option>)}
              {!people.some(p => p.id === ownerId) && <option disabled value={ownerId}>请选择可用账号</option>}
            </select></label>
            <label>复查日期<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
          </div>
          <label>跟进说明<textarea rows={2} maxLength={500} value={note} placeholder="例如，联系美术确认参考图，记录对打样的影响"
            onChange={e => setNote(e.target.value)} /></label>
          <button className="action-primary justify-self-end" type="button" disabled={!due || !note.trim() || !ownerId}
            onClick={() => void submit("save")}>{current ? "保存修改" : "保存跟进"}</button>
        </>}
        {canWrite && current && <div className="follow-result">
          <label>办结结果<input value={result} maxLength={500} placeholder="填写本次跟进结果" onChange={e => setResult(e.target.value)} /></label>
          <button type="button" className="action-quiet" onClick={() => void submit("close")}>办结跟进</button>
        </div>}
      </fieldset>}
      {error && <div role="alert" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{error}
        {(stale || !history) && <button type="button" className="ml-2 font-semibold underline" onClick={() => {
          if (dirty && !window.confirm("重新载入会放弃本次输入，继续吗？")) return;
          setHistory(undefined); setStale(false); setError(""); setAttempt(a => a+1);
        }}>重新载入</button>}
      </div>}
      {history && history.length > 0 && <section className="mt-4"><h3 className="font-semibold">跟进记录</h3>
        {history.map(row => <article key={row.id} className="follow-history">
          <b>{row.closed ? "已办结" : row.owner + " · " + row.due + " 复查"}</b>
          <p>{row.note}</p><small>{row.author} · {new Date(row.time).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}</small>
        </article>)}
      </section>}
    </div>
  </dialog>;
}

function entries(projects: Project[], ctx: Context) {
  const rows = [];
  for (const project of projects) for (const task of project.tasks) {
    const key = taskKey(project.id, task.no);
    const entry = ctx.byTask.get(key);
    const target = { projectId: project.id, taskNo: task.no, label: project.name + " · #" + task.no + " " + task.name,
      finished: !!task.actualFinish || /取消|停用/.test(task.status) };
    if (entry) rows.push({ key, target, project, task, owner: entry.owner, due: entry.due,
      mine: entry.ownerId === ctx.user.id, note: entry.note, kind: entry.closed ? "closed" : "open" });
    const review = task.review;
    if (review && !target.finished && !review.feedback) {
      rows.push({ key: key + ":reply", target, project, task, owner: task.owner, due: review.due || "",
        mine: task.assignedId ? task.assignedId === ctx.user.id : [ctx.user.name,ctx.user.id,ctx.user.loginName].includes(task.owner),
        note: "等待 " + (review.target || "审核方") + " 反馈", kind: "reply" });
    }
  }
  return rows.sort((a,b) => (a.due || "9999").localeCompare(b.due || "9999") || a.key.localeCompare(b.key));
}

export function FollowNotice({ projects, today, show }: { projects: Project[]; today: string; show: () => void }) {
  const ctx = useContext(Context);
  if (!ctx) return null;
  const rows = entries(projects, ctx).filter(row => row.mine && row.kind !== "closed");
  const due = rows.filter(row => row.due && row.due <= today);
  const count = new Set(due.map(row => taskKey(row.target.projectId, row.target.taskNo))).size;
  return <button type="button" className="follow-notice" onClick={show}>
    <BellRing size={18}/><b>我的跟进</b>
    <span>{count ? count + " 项任务今天到期或已逾期" : rows.length ? "当前无到期事项" : "暂无待办"}</span>
    <strong>查看清单 →</strong>
  </button>;
}

export function FollowBoard({ projects, today, open }: {
  projects: Project[]; today: string; open: (projectId: string, taskNo: number) => void;
}) {
  const ctx = useContext(Context);
  const [scope, setScope] = useState("mine");
  const [view, setView] = useState("all");
  const router = useRouter();
  if (!ctx) return null;
  const rows = entries(projects, ctx).filter(r => r.mine || scope === "all");
  const sections = [
    ["all", "待跟进"], ["due", "到期与逾期"], ["reply", "待收反馈"], ["closed", "已办结"],
  ];
  const matches = (key: string) => rows.filter(r => key === "all" ? r.kind !== "closed"
    : key === "due" ? r.kind !== "closed" && r.due && r.due <= today : r.kind === key);
  const visible = matches(view);
  return <section className="sheet follow-board">
    <div className="desk-heading">
      <div><h2>复查与反馈</h2><p>按日期排列。人工跟进与送审回执分别列出，办结跟进不会代替反馈。</p></div>
      <div className="control-bar">
        <select aria-label="跟进范围" value={scope} onChange={e => setScope(e.target.value)}>
          <option value="mine">与我有关</option><option value="all">全部成员</option>
        </select>
        <button type="button" className="action-quiet" onClick={() => router.refresh()}>刷新清单</button>
      </div>
    </div>
    <div className="follow-views">{sections.map(([key,label]) => <button key={key} type="button" aria-pressed={view === key}
      onClick={() => setView(key)}>{label} · {matches(key).length}</button>)}</div>
    {!visible.length && <div className="desk-empty"><CalendarCheck size={24}/>当前筛选下暂无事项，可在任务详情中安排跟进。</div>}
    {visible.map(row => {
      const done = row.kind === "closed";
      const due = row.due && row.due <= today && !done;
      return <article key={row.key} className="follow-line">
        <div><span className="state-tag" data-state={done ? "active" : due ? "delay" : "review"}>
          {done ? "已办结" : !row.due ? "未约日期" : row.due < today ? "已逾期" : row.due === today ? "今天到期" : "待跟进"}
        </span><p>{done ? "原定 " : ""}{row.due}</p></div>
        <div><h3>{row.project.code} · {row.project.name}　#{row.task.no} {row.task.name}</h3>
          <p>{row.kind === "reply" ? "送审" : "复查"} · {row.owner}　{row.task.status}</p>
          <div className="mt-1">{row.note}</div>
        </div>
        <div className="control-bar">
          {row.kind !== "reply" && <button type="button" className="action-quiet" onClick={() => ctx.open(row.target)}>
            {done ? "查看记录" : "处理跟进"}</button>}
          <button type="button" className="action-primary" onClick={() => open(row.project.id, row.task.no)}>
            {row.kind === "reply" ? "查看送审" : "进入任务"}</button>
        </div>
      </article>;
    })}
  </section>;
}
