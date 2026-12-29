"use client";

import { HistoryButton, Reconcile } from "./project-changes";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState } from "react";
import { Archive, ArchiveRestore, Check, Pencil, Plus, Search, X } from "lucide-react";
import { blankValues, fields, required, type ProjectRow, type Operation, type Values } from "./fields";

const labels = { create: "新增项目", edit: "编辑项目", archive: "移出规划", restore: "恢复规划" };
const outline = "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium hover:bg-slate-50 disabled:opacity-50";
const primary = "action-primary";
const input = "mt-1.5 h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100 sm:text-sm";
type Change = { action: Operation; row?: ProjectRow };

export function ProjectEditor({ rows, initialId }: { rows: ProjectRow[]; initialId?: string }) {
  const router = useRouter();
  const selected = rows.find((row) => row.id === initialId);
  const [change, setChange] = useState<Change | null>(selected ? { action: selected.archived ? "restore" : "edit", row: selected } : null);
  const [archived, setArchived] = useState(!!selected?.archived);
  const [team, setTeam] = useState("");
  const teams = Array.from(new Set(rows.map(r => r.values.projectTeamId).filter(Boolean))).sort((a,b) => a.localeCompare(b, "zh-CN"));
  const selectedTeam = teams.includes(team) ? team : "";
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<{ message: string; scheduled: boolean } | null>(null);
  const counts = [rows.filter((r) => !r.archived).length, rows.filter((r) => r.archived).length];
  const term = query.trim().toLowerCase();
  const visible = rows.filter((r) => r.archived === archived && (!selectedTeam || r.values.projectTeamId === selectedTeam) && Object.values(r.values).some((v) => v.toLowerCase().includes(term)));
  const close = () => {
    setChange(null);
    if (initialId) router.replace("/projects");
  };

  return (
    <main className="min-w-0">
      <header className="page-head">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">项目维护</h1>
          <p className="mt-1.5 text-sm text-slate-500">在线维护项目资料，确认保存后自动更新排期。</p>
        </div>
        <button className={primary + " shrink-0"} onClick={() => setChange({ action: "create" })}><Plus size={17} />新增项目</button>
      </header>
      {notice && <div role="status" className={"mb-4 rounded-lg px-4 py-3 text-sm " + (notice.scheduled ? "bg-emerald-50 text-emerald-900" : "bg-amber-100 text-amber-950")}>{notice.message}</div>}
      <section className="sheet project-list">
        <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
            {["在排项目", "已移出"].map((title, i) => (
              <button key={title} aria-pressed={archived === Boolean(i)} onClick={() => setArchived(Boolean(i))}
                className={"rounded-md px-3 py-2 text-sm " + (archived === Boolean(i) ? "bg-white font-semibold text-teal-800 shadow-sm" : "text-slate-600")}>
                {title} <span className="ml-1 tabular-nums">{counts[i]}</span>
              </button>
            ))}
          </div>
          <div className="control-bar">
            <select value={selectedTeam} onChange={(e) => setTeam(e.target.value)} aria-label="按项目组筛选">
              <option value="">全部项目组</option>
              {teams.map(t => <option key={t}>{t}</option>)}
            </select>
            <label className="control-search">
            <Search size={17} />
            <input aria-label="搜索项目" type="search" placeholder="编号、项目名称、IP 或负责人" className="text-sm sm:w-60" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
          </div>
        </div>
        <div className="hidden grid-cols-[2fr_1.35fr_1fr_1fr_192px] gap-4 border-y border-slate-100 bg-slate-50 px-6 py-3 text-xs font-semibold text-slate-500 lg:grid">
          <span>项目 / 编号</span><span>项目组 / 产品研发</span><span>计划上线</span><span>{archived ? "恢复阶段" : "当前阶段"}</span><span className="text-right">操作</span>
        </div>
        {visible.map((row) => (
          <article key={row.id} className="grid grid-cols-2 items-center gap-3 border-t border-slate-100 px-4 py-5 text-sm hover:bg-teal-50/40 lg:grid-cols-[2fr_1.35fr_1fr_1fr_192px] lg:gap-4 lg:px-6">
            <div className="col-span-2 break-all lg:col-span-1">
              <h2 className="font-semibold text-slate-900">{row.values.projectName}</h2>
              <div className="mt-1 text-xs text-slate-500">{row.values.projectCode || "未编号"} · {row.values.ipName || "未填 IP"}</div>
            </div>
            <div className="break-all">{row.values.projectTeamId || "未分组"}<div className="mt-1 text-xs text-slate-500">{row.values.projectOwnerId || "待指定产品研发"}</div></div>
            <div className="tabular-nums"><div className="mb-1 text-xs text-slate-500 lg:hidden">计划上线</div>{row.values.plannedLaunchDate}</div>
            <div className="col-span-2 lg:col-span-1"><span className="state-tag" data-state={archived ? "future" : "active"}>{archived ? "恢复至" + row.restoreStage : row.stage}</span>
              <div><HistoryButton row={row} /></div>
              {archived && row.reason && <div className="mt-2 break-all text-xs text-slate-500">{row.reason}</div>}
            </div>
            <div className="col-span-2 flex flex-wrap justify-end gap-2 lg:col-span-1">
              {archived ? <button className={outline} onClick={() => setChange({ action: "restore", row })}><ArchiveRestore size={15} />恢复规划</button> : <>
                <button className={outline + " edit-project"} onClick={() => setChange({ action: "edit", row })}><Pencil size={15}/>编辑</button>
                <button className={outline} onClick={() => setChange({ action: "archive", row })}><Archive size={15} />移出规划</button>
              </>}
            </div>
          </article>
        ))}
        {!visible.length && <div className="border-t border-slate-100 px-6 py-16 text-center text-sm text-slate-500">
          {query || selectedTeam ? "没有匹配的项目" : archived ? "没有已移出的项目" : "暂无在排项目"}
          {(query || selectedTeam) && <button className="ml-3 text-teal-700" onClick={() => {setQuery(""); setTeam("");}}>清除筛选</button>}
        </div>}
      </section>
      {change && <Editor key={change.row?.id ?? "new"} change={change} onClose={close} onSaved={(result) => {
        setArchived(change.action === "archive");
        setQuery("");
        setNotice(result);
        close();
        router.refresh();
      }} />}
    </main>
  );
}

function Editor({ change: { action, row: original }, onClose, onSaved }: {
  change: Change;
  onClose: () => void;
  onSaved: (result: { message: string; scheduled: boolean }) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [row, setRow] = useState(original);
  const [conflict, setConflict] = useState<ProjectRow>();
  const bodyRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const [draft, setDraft] = useState<Values>(() => row?.values ?? blankValues());
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const scope = action === "archive" || action === "restore";
  const delayed = !!row && action === "edit" && draft.plannedLaunchDate > row.values.plannedLaunchDate;
  const diff = fields.filter(([key]) => draft[key].trim() !== (row?.values[key] ?? ""));
  const needsReason = delayed || scope;
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const dirty = diff.length > 0 || !!reason.trim();
  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, busy]);
  useEffect(() => { bodyRef.current?.scrollTo(0, 0); }, [confirm, conflict]);
  function dismiss() {
    if (busy || (dirty && !window.confirm("放弃尚未保存的项目修改？"))) return;
    if (conflict || row !== original || uncertain) router.refresh();
    onClose();
  }

  async function submit() {
    setError("");
    if (busy || uncertain || conflict) return;
    if (needsReason && !reason.trim()) return setError("请填写具体原因。");
    if (!scope && !confirm) {
      if (draft.projectStartDate > draft.plannedLaunchDate) return setError("启动日期不能晚于计划上线日期。");
      if (!diff.length) return setError("项目信息没有变化。");
      setConfirm(true);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/project-maintenance", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: row?.id, version: row?.version, action, reason: needsReason ? reason : "",
          values: Object.fromEntries(diff.map(([key]) => [key, draft[key].trim()])) }),
      });
      const result = await res.json();
      if (res.status === 409 && action === "edit" && row && result.latest?.id === row.id && !result.latest.archived) {
        setConflict(result.latest);
        return;
      }
      if (!res.ok || !result.saved) {
        if (res.status >= 500 || result.message?.includes("刷新")) setUncertain(true);
        setError(result.message || "未能确认结果，请刷新后核对。");
        return;
      }
      onSaved(result);
    } catch {
      setUncertain(true);
      setError("网络中断，请刷新核对保存结果，勿重复提交。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} aria-labelledby="project-dialog-title" onCancel={(e) => { e.preventDefault(); dismiss(); }}
      className="fixed inset-0 m-auto max-h-[92dvh] w-[min(94vw,720px)] rounded-2xl bg-white text-slate-900 shadow-xl backdrop:bg-slate-950/40">
      <form className="flex max-h-[92dvh] flex-col" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div><h2 className="text-lg font-semibold" id="project-dialog-title">{conflict ? "核对并发修改" : confirm ? "核对变更" : labels[action]}</h2>
            {row && <p className="mt-1 break-all text-sm text-slate-500">{row.values.projectCode} · {row.values.projectName}</p>}</div>
          <button type="button" aria-label="关闭" className="rounded-lg p-2 hover:bg-slate-100" disabled={busy} onClick={dismiss}><X size={20}/></button>
        </div>
        <div ref={bodyRef} className="min-h-0 overflow-y-auto p-5">
          {conflict && row ? (
            <Reconcile base={row} local={draft} latest={conflict} proceed={values => {
              setRow(conflict);
              setDraft(values);
              setConflict(undefined);
              setConfirm(false);
              setError("");
            }}/>
          ) : scope && row ? (
            <div className="grid gap-3 text-sm leading-6">
              <p className="rounded-lg bg-amber-50 p-4 text-amber-950">{action === "archive"
                ? "移出后将退出当前排期、产品组跟进清单和在排财务测算。保留建模、附件和历史记录，可从“已移出”恢复。"
                : "恢复后沿用原项目 ID 和关联记录，重新加入排期。请一并复查未办结的跟进。恢复阶段为“" + row.restoreStage + "”。"}</p>
              <p>关联任务 {row.tasks} 条 · 建模款式 {row.styles} 条 · {row.finance ? "已关联财务记录" : "无财务记录"}</p>
              {row.reason && <p className="break-all text-slate-600">移出原因　{row.reason}</p>}
            </div>
          ) : confirm ? (
            <div className="grid gap-2">
              {diff.map(([key, label]) => <div key={key} className="grid grid-cols-[5.5rem_1fr] gap-3 border-b border-slate-100 py-2 text-sm">
                <div className="text-slate-500">{label}</div>
                <div className="break-all">{row && <span className="text-slate-500">{row.values[key] || "空"} → </span>}<b>{draft[key].trim() || "清空"}</b></div>
              </div>)}
              {delayed && <p className="break-all text-sm text-amber-800">延期原因　{reason}</p>}
            </div>
          ) : (
            <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2">
              {fields.map(([key, label, type]) => {
                const mandatory = required.has(key) || (key === "projectCode" && (!row || !!row.values.projectCode));
                const group = key === "projectCode" ? "项目资料" : key === "projectStartDate" ? "计划日期"
                  : key === "projectTeamId" ? "项目分工" : key === "styleCount" ? "产品规划" : "";
                return <Fragment key={key}>
                  {group && <h3 className="edit-group">{group}
                    {key === "projectCode" && <small>带 * 的项目必填</small>}</h3>}
                  <label className="min-w-0 text-sm font-medium">
                  {label}{mandatory && <span className="text-rose-700" aria-hidden="true"> *</span>}
                  <input aria-label={label} required={mandatory} type={type} value={draft[key]} maxLength={160}
                    min={type === "number" ? 1 : undefined} className={input} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}/>
                  </label>
                </Fragment>;
              })}
            </div>
          )}
          {needsReason && !confirm && !conflict && <label className="mt-4 block text-sm font-medium">
            {delayed ? "延期原因" : labels[action] + "原因"} <span className="text-rose-700">*</span>
            <textarea required disabled={busy} aria-label="操作原因" className={input + " min-h-20 py-2"} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)}/>
          </label>}
        </div>
        {error && <div role="alert" className="mx-5 mb-3 rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</div>}
        <div className="flex justify-end gap-3 border-t border-slate-100 p-4">
          <button type="button" className={outline} disabled={busy} onClick={() => { if (confirm && !uncertain && !conflict) { setConfirm(false); setError(""); } else dismiss(); }}>{confirm && !uncertain && !conflict ? "返回修改" : "取消"}</button>
          {conflict ? null : uncertain ? <button type="button" className={primary} onClick={() => window.location.reload()}>刷新核对</button> :
            <button type="submit" className={primary} disabled={busy}><Check size={16}/>{busy ? "保存并重算中…" : scope ? "确认" + labels[action] : confirm ? "确认保存" : "核对变更"}</button>}
        </div>
      </form>
    </dialog>
  );
}
