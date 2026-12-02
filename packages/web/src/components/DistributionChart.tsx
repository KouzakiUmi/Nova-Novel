import { useRef } from "react";
import { Download } from "lucide-react";

export interface ChartColumn {
  label: string;
  tick: string;
  value: number;
}

export function downloadChartFile(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DistributionChart({ title, scope, unit, columns, color, onSelect }: {
  title: string; scope: string; unit: string; columns: ChartColumn[]; color: string; onSelect: (index: number) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const highest = Math.max(1, ...columns.map(column => column.value));
  const magnitude = 10 ** Math.floor(Math.log10(highest));
  const step = Math.max(1, Math.ceil(highest / (4 * magnitude / 10)) * magnitude / 10);
  const max = step * 4;
  const left = 88, right = 772, baseline = 228, height = 142;
  const width = (right - left) / Math.max(1, columns.length);
  const tickInterval = Math.max(1, Math.ceil(columns.length / 6));
  function save() {
    if (!svg.current) return;
    const xml = new XMLSerializer().serializeToString(svg.current);
    downloadChartFile(scope + " - " + title + ".svg", new Blob([xml], { type: "image/svg+xml;charset=utf-8" }));
  }
  return <section className="distribution-chart">
    <div className="analysis-svg-wrap">
      <svg ref={svg} viewBox="0 0 800 270" width="800" height="270" role="img" aria-label={scope + " · " + title}
        fontFamily="system-ui, sans-serif" fontSize="13" fill="#34453b" xmlns="http://www.w3.org/2000/svg">
        <title>{scope} · {title}</title>
        <rect width="800" height="270" rx="12" fill="#fffefa" />
        <text x="24" y="30" fontSize="19" fontWeight="600">{title}</text>
        <text x="24" y="53" fill="#546454">{scope.length > 72 ? scope.slice(0, 69) + "…" : scope}</text>
        <text x="24" y="77" fill="#546454">{unit}</text>
        {[0, 1, 2, 3, 4].map(level => {
          const y = baseline - height * level / 4;
          return <g key={level}><line x1={left} x2={right} y1={y} y2={y} stroke="#dedfd6" />
            <text x={left - 10} y={y + 4} textAnchor="end">{(step * level).toLocaleString("zh-CN", {maximumFractionDigits: 1})}</text></g>;
        })}
        {columns.map((column, index) => {
          const x = left + width * index, h = column.value / max * height;
          const bar = Math.min(70, width * .72);
          const showTick = index === 0 || index === columns.length - 1 || (index % tickInterval === 0 && index < columns.length - Math.max(1, tickInterval / 2));
          return <g key={index} className="analysis-bar" onClick={() => onSelect(index)} style={{cursor: "pointer"}}>
            <title>{column.label + " · " + column.value.toLocaleString() + " " + unit}</title>
            <rect x={x} y={79} width={width} height={baseline - 79 + 6} fill="transparent" />
            <rect x={x + (width - bar) / 2} y={baseline - Math.max(2, h)} width={bar} height={Math.max(2, h)}
              rx={Math.min(3, bar / 4)} fill={column.value ? color : "#c1c8bd"} />
            {showTick && <text x={x + width / 2} y={baseline + 23} textAnchor="middle">{column.tick}</text>}
          </g>;
        })}
      </svg>
    </div>
    <div className="chart-actions">
      <button type="button" className="text-button" onClick={save}><Download size={15} />导出 SVG 图表</button>
      <details><summary>查看图表数据</summary><table><thead><tr><th>范围</th><th>{title}（{unit}）</th></tr></thead>
        <tbody>{columns.map((column, index) => <tr key={index}><td><button className="text-button" onClick={() => onSelect(index)}>{column.label}</button></td><td>{column.value.toLocaleString()}</td></tr>)}</tbody></table></details>
    </div>
  </section>;
}
