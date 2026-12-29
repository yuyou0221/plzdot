"use client";

import { useEffect, useRef, useState } from "react";
import { History, X } from "lucide-react";
import { compareEdits, reapplyEdits, type Field, type ProjectHistory, type ProjectRow, type Values } from "./fields";

export function HistoryButton({ row }: { row: ProjectRow }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)} className="mt-1 inline-flex min-h-8 items-center gap-1 text-sm font-semibold text-teal-800 hover:underline">
      <History size={14}/>变更记录
    </button>
    {open && <HistoryDialog row={row} close={() => setOpen(false)} />}
  </>;
}

function HistoryDialog({ row, close }: { row: ProjectRow; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<ProjectHistory[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    const controller = new AbortController();
    void fetch("/api/project-maintenance?" + new URLSearchParams({ id: row.id }),
      { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      setRows((await response.json()).rows);
    }).catch(() => { if (!controller.signal.aborted) setError("读取失败，请关闭后重新打开。"); });
    return () => { controller.abort(); el.close(); };
  }, [row.id]);
  return <dialog ref={ref} className="follow-dialog" aria-labelledby="project-history" onCancel={close}>
    <header>
      <div><h2 id="project-history">项目维护变更记录</h2><p>{row.values.projectCode} · {row.values.projectName}</p></div>
      <button type="button" aria-label="关闭记录" onClick={close}><X size={20}/></button>
    </header>
    <div className="follow-body">
      <p className="text-sm text-slate-600">仅列出在项目维护页保存的变更，按最新时间排列。</p>
      {error && <p role="alert">{error}</p>}
      {!rows && !error && <p role="status">读取中…</p>}
      {rows?.length === 0 && <p className="py-5">尚无网页维护记录。</p>}
      {rows?.map(entry => <section className="follow-history" key={entry.id}>
        <b>{entry.action} · {entry.author}</b>
        <div><small>{new Date(entry.time).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}</small></div>
        {entry.reason && <p className="rounded-lg bg-amber-50 p-2 text-amber-950">原因　{entry.reason}</p>}
        {entry.edits.map(edit => <div className="project-delta" key={edit.label}>
          <span>{edit.label}</span><div>{edit.before || "空"} → <b>{edit.after || "清空"}</b></div>
        </div>)}
      </section>)}
    </div>
  </dialog>;
}

export function Reconcile({ base, local, latest, proceed }: {
  base: ProjectRow; local: Values; latest: ProjectRow; proceed: (draft: Values) => void;
}) {
  const [decisions, setDecisions] = useState<Partial<Record<Field, "mine" | "latest">>>({});
  const edits = compareEdits(base.values, local, latest.values);
  const changes = edits.filter(item => item.before !== item.latest);
  const pending = changes.filter(item => item.conflict && !decisions[item.key]);
  return <div className="reconcile">
    <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950" role="alert">
      这次没有保存。已保留你的输入。其他人改过的字段如下，双方都改过的字段需要你选择。
    </p>
    {changes.length === 0 && <p className="mt-3">项目版本已变化，可编辑的字段没有变化。请核对最新项目状态。</p>}
    <p className="mt-2 text-sm text-slate-600">最新阶段　{latest.stage}　·　更新于 {new Date(latest.version).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai",hour12:false})}</p>
    {changes.map(item => <fieldset key={item.key} className="mt-4 grid min-w-0 gap-2 rounded-lg border border-slate-200 p-3">
      <legend className="px-2 font-semibold">{item.label}</legend>
      <div className="text-sm text-slate-600">修改前　{item.before || "空"}</div>
      {item.conflict ? (["latest","mine"] as const).map(option => <label key={option}>
        <input type="radio" name={item.key} checked={decisions[item.key] === option}
          onChange={() => setDecisions(prev => ({ ...prev, [item.key]: option }))} />
        <span>{option === "latest" ? "采用最新值" : "采用我的输入"}　{item[option] || "清空"}</span>
      </label>) : <div>已采用最新值　<b>{item.latest || "空"}</b></div>}
    </fieldset>)}
    <p className="mt-4 text-sm text-slate-600">只由你修改的内容会保留。返回编辑后，仍需核对变更并确认保存。</p>
    <button type="button" className="action-primary mt-3" disabled={pending.length > 0}
      onClick={() => proceed(reapplyEdits(base.values, local, latest.values, decisions))}>
      {pending.length ? "还有 " + pending.length + " 项待选择" : "带入选择，返回编辑"}
    </button>
  </div>;
}
