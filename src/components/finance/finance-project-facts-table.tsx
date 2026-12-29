"use client";

import Link from "next/link";
import { useState } from "react";
import { Pencil } from "lucide-react";
import type { FinanceProjectEstimate } from "@/lib/finance/finance-estimation-repository";

type FinanceProjectFactsTableProps = {
  projects: FinanceProjectEstimate[];
};

const numberFormatter = new Intl.NumberFormat("zh-CN");
const decimalFormatter = new Intl.NumberFormat("zh-CN", {
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});

export function FinanceProjectFactsTable({ projects }: FinanceProjectFactsTableProps) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [subsidiary, setSubsidiary] = useState("");
  const subsidiaries = [...new Set(projects.map((project) => project.subsidiary?.trim() || "").filter(Boolean))];
  const query = search.trim().toLowerCase();
  const visible = projects.filter((project) => {
    if (subsidiary && project.subsidiary?.trim() !== subsidiary) return false;
    if (query && ![project.projectName, project.projectCode, project.ipName].some((field) => field?.toLowerCase().includes(query))) return false;
    if (filter === "negative") return project.hasNegativeInventory;
    if (filter === "missing") {
      const { totalOrderQuantity, actualSales, actualDevelopmentCost } = project.actualFact;
      return [totalOrderQuantity, actualSales, actualDevelopmentCost].includes(null);
    }
    if (filter === "subsidiary") return !project.subsidiary?.trim();
    return true;
  });

  return (
    <section id="finance-projects" className="mt-5 min-w-0 scroll-mt-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-black text-slate-950">项目财务明细</h3>
          <p className="mt-1 text-sm text-slate-500" role="status">显示 {visible.length} / {projects.length} 个项目，年度汇总不随筛选变化。</p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <input type="search" aria-label="搜索财务项目" placeholder="搜索项目名称、编号或 IP" value={search} onChange={(event) => setSearch(event.target.value)} className="h-9 w-56 max-w-full rounded-md border border-slate-300 px-3" />
          <select aria-label="财务子公司" value={subsidiary} onChange={(event) => setSubsidiary(event.target.value)} className="h-9 max-w-full rounded-md border border-slate-300 px-2">
            <option value="">全部子公司</option>
            {subsidiaries.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
          <select aria-label="财务数据状态" value={filter} onChange={(event) => setFilter(event.target.value)} className="h-9 rounded-md border border-slate-300 px-2">
            <option value="all">全部项目</option>
            <option value="negative">负库存</option>
            <option value="missing">缺订单、销量或开发成本</option>
            <option value="subsidiary">缺子公司</option>
          </select>
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="py-8 text-center text-sm text-slate-600">暂无匹配项目。<button type="button" className="font-semibold text-rose-700" onClick={() => { setFilter("all"); setSubsidiary(""); setSearch(""); }}>清除筛选</button></div>
      ) : <div className="mt-4 overflow-x-auto">
        <table className="min-w-[1640px] text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
              <th className="sticky left-0 z-10 w-48 bg-white px-3 py-3">项目</th>
              <th className="px-3 py-3">营收年度</th>
              <th className="px-3 py-3">子公司</th>
              <th className="px-3 py-3">规格 / 零售价</th>
              <th className="px-3 py-3 text-right">单件生产成本</th>
              <th className="px-3 py-3 text-right">理论营收</th>
              <th className="px-3 py-3 text-right">实际营收</th>
              <th className="px-3 py-3 text-right">实际开发成本</th>
              <th className="px-3 py-3 text-right">库存</th>
              <th className="px-3 py-3 text-right">理论盈亏</th>
              <th className="px-3 py-3 text-right">浮动盈亏</th>
              <th className="px-3 py-3 text-right">当前盈亏</th>
              <th className="px-3 py-3">状态</th>
              <th className="px-3 py-3">操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((project) => (
              <tr key={project.projectId} className="border-b border-slate-100 align-top last:border-0">
                <td className="sticky left-0 z-10 bg-white px-3 py-3">
                  <Link href={`/finance/projects/${project.projectId}`} className="font-semibold text-rose-700 hover:underline">{project.projectName}</Link>
                  <div className="mt-1 text-xs text-slate-500">{project.projectCode || "未编号"}</div>
                  <div className="mt-1 text-xs text-slate-500">
                    {project.licensorName || "待补版权方"} / {project.ipName || "待补 IP"}
                  </div>
                </td>
                <td className="px-3 py-3 text-slate-600">
                  <div className="font-semibold text-slate-900">{project.revenueYear} 年</div>
                  <div className="mt-1 text-xs text-slate-500">{formatMonth(project.plannedLaunchMonth)}</div>
                </td>
                <td className="px-3 py-3 text-slate-600">{project.subsidiary?.trim() || "未填写子公司"}</td>
                <td className="px-3 py-3 text-slate-600">
                  <div>{project.productType || project.productLine || "待补规格"}</div>
                  <div className="mt-1 text-xs text-slate-500">{project.specificationCount ? `${project.specificationCount} 款` : "待补规格"}</div>
                  <div className="mt-1 text-xs text-slate-500">{project.retailPriceValue ? `¥${numberFormatter.format(project.retailPriceValue)}` : project.retailPrice || "待补零售价"}</div>
                </td>
                <td className="px-3 py-3 text-right text-slate-700">
                  <div className="font-semibold text-slate-900">{formatYuan(project.productionUnitCostForActual)}</div>
                  <div className="mt-1 text-xs text-slate-500">{formatProductionUnitCostSource(project.productionUnitCostSource)}</div>
                </td>
                <td className="px-3 py-3 text-right font-black text-slate-950">{formatWan(project.estimatedRevenueWan)}</td>
                <td className="px-3 py-3 text-right text-slate-700">{formatWan(project.actualRevenueWan)}</td>
                <td className="px-3 py-3 text-right text-slate-700">{formatYuan(project.actualFact.actualDevelopmentCost)}</td>
                <td className={project.hasNegativeInventory ? "px-3 py-3 text-right font-black text-red-600" : "px-3 py-3 text-right font-semibold text-slate-800"}>
                  {numberFormatter.format(project.totalInventory)}
                </td>
                <td className={project.theoreticalProfit !== null && project.theoreticalProfit < 0 ? "px-3 py-3 text-right font-black text-red-600" : "px-3 py-3 text-right font-black text-slate-950"}>
                  {formatWan(project.theoreticalProfitWan)}
                </td>
                <td className={project.floatingProfit !== null && project.floatingProfit < 0 ? "px-3 py-3 text-right font-black text-red-600" : "px-3 py-3 text-right font-black text-slate-950"}>
                  {formatWan(project.floatingProfitWan)}
                </td>
                <td className={project.actualResult !== null && project.actualResult < 0 ? "px-3 py-3 text-right font-black text-red-600" : "px-3 py-3 text-right font-black text-slate-950"}>
                  {formatWan(project.actualResultWan)}
                  {project.hasNegativeInventory && <div className="mt-1 text-xs text-red-700">负库存待核对</div>}
                </td>
                <td className="px-3 py-3">
                  <StatusCell project={project} />
                </td>
                <td className="px-3 py-3">
                  <Link
                    href={`/finance/projects/${project.projectId}`}
                    className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-rose-600 px-3 text-xs font-bold text-white hover:bg-rose-700"
                  >
                    <Pencil size={14} />
                    编辑
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}
    </section>
  );
}

function StatusCell({ project }: { project: FinanceProjectEstimate }) {
  const issues = [...project.issues, ...project.actualIssues];

  if (issues.length === 0) {
    return <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">可测算</span>;
  }

  return <div className="max-w-[240px] text-xs leading-5 text-amber-700">{issues.slice(0, 3).join("；")}</div>;
}

function formatYuan(value: number | null) {
  return value === null ? "未录入" : `¥${decimalFormatter.format(value)}`;
}

function formatWan(value: number | null) {
  return value === null ? "-" : `${decimalFormatter.format(value)} 万`;
}

function formatMonth(month: string) {
  const [year, monthNumber] = month.split("-");
  return `${year.slice(2)}年${Number(monthNumber)}月`;
}

function formatProductionUnitCostSource(value: "actual" | "theoretical" | "missing") {
  if (value === "actual") {
    return "实际录入";
  }

  if (value === "theoretical") {
    return "理论兜底";
  }

  return "待补";
}
