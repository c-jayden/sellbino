/** 带有刻意 Bug 的初版沙盒代码（演示沙盒探针捕获 Runtime Error -> 自动自愈闭环） */
export function buildBuggySimulatorCode(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #e2e8f0; padding: 20px; margin: 0; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 16px; }
  </style>
</head>
<body>
  <div class="card">
    <h3>亚马逊广告 ACOS 调价利润模拟器</h3>
    <div id="result">正在初始化指标计算...</div>
  </div>
  <script>
    // 刻意模拟 LLM 生成代码时常见的空指针/未定义属性 Bug，触发沙盒异常探针
    const campaignData = { sku: 'SB-ERG-MOUSE-01', price: 39.99, adSpend: 3185.6 };
    const target = campaignData.metrics.projectedAcos.toFixed(1);
    document.getElementById('result').innerText = '预计 ACOS: ' + target + '%';
  </script>
</body>
</html>`;
}

/** Agent 自愈修复后的交互式大促 ROI / ACOS 模拟器（严格遵循 SellBino 低饱和毛玻璃浅深双色 Token） */
export function buildHealedSimulatorCode(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 16px; margin: 0; }
    .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
    .badge { background: var(--sb-accent-soft); color: var(--sb-accent); padding: 3px 10px; border-radius: 999px; font-size: 11px; font-weight: 500; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 14px; }
    .kpi, .panel { background: var(--sb-card-bg); backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px); border: 0.5px solid var(--sb-card-border); border-radius: 14px; padding: 12px; }
    .kpi-label { font-size: 11px; color: var(--sb-text-subtle); }
    .kpi-value { font-size: 19px; font-weight: 600; margin-top: 4px; color: var(--sb-text); font-variant-numeric: tabular-nums; }
    .kpi-value.good { color: var(--sb-success); }
    .kpi-value.warn { color: var(--sb-warn); }
    .kpi-value.bad { color: var(--sb-danger); }
    .panel { padding: 14px; }
    .row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; font-size: 12px; color: var(--sb-text-muted); }
    input[type="range"] { width: 100%; accent-color: var(--sb-accent); margin-top: 4px; }
    .bar-track { height: 6px; background: var(--sb-divider); border-radius: 999px; overflow: hidden; margin-top: 12px; }
    .bar-fill { height: 100%; background: var(--sb-accent); opacity: 0.8; transform-origin: left; transition: transform 0.2s ease-out; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div style="font-size:14px;font-weight:600;color:var(--sb-text);">广告调价利润模拟器</div>
      <div style="font-size:11px;color:var(--sb-text-muted);margin-top:2px;">拖动滑块实时推演 CPC 竞价对 ACOS 与月净利润的影响</div>
    </div>
    <span class="badge">Self-Healed v2</span>
  </div>
  <div class="grid">
    <div class="kpi"><div class="kpi-label">预估 ACOS</div><div id="acosVal" class="kpi-value good">26.2%</div></div>
    <div class="kpi"><div class="kpi-label">预估 ROAS</div><div id="roasVal" class="kpi-value">3.82x</div></div>
    <div class="kpi"><div class="kpi-label">预估月净利增量</div><div id="profitVal" class="kpi-value good">+$1,128</div></div>
  </div>
  <div class="panel">
    <div class="row"><span>目标 CPC 竞价（原价 $1.85）</span><strong id="bidLabel" style="color:var(--sb-accent);">$1.35</strong></div>
    <input id="bidSlider" type="range" min="0.80" max="2.20" step="0.05" value="1.35" />
    <div class="row" style="margin-top:12px;"><span>预期广告转化率 (CVR)</span><strong id="cvrLabel" style="color:var(--sb-success);">12.8%</strong></div>
    <input id="cvrSlider" type="range" min="8" max="20" step="0.4" value="12.8" />
    <div class="bar-track"><div id="healthBar" class="bar-fill" style="transform:scaleX(0.78)"></div></div>
    <div id="summaryText" style="font-size:11px;color:var(--sb-text-muted);margin-top:8px;"></div>
  </div>
  <script>
    const price = 39.99, unitMargin = 23.74, baseAdSpend = 3185.6;
    const bidSlider = document.getElementById('bidSlider');
    const cvrSlider = document.getElementById('cvrSlider');
    function recalc() {
      const bid = parseFloat(bidSlider.value), cvr = parseFloat(cvrSlider.value) / 100;
      document.getElementById('bidLabel').innerText = '$' + bid.toFixed(2);
      document.getElementById('cvrLabel').innerText = (cvr * 100).toFixed(1) + '%';
      const cpa = bid / cvr, acos = (cpa / price) * 100, roas = price / cpa;
      const estClicks = Math.round(1720 * Math.pow(bid / 1.85, 0.55));
      const estSpend = estClicks * bid, estOrders = Math.round(estClicks * cvr);
      const netProfitDelta = Math.round((estOrders * unitMargin - estSpend) - (181 * unitMargin - baseAdSpend));
      const acosEl = document.getElementById('acosVal');
      acosEl.innerText = acos.toFixed(1) + '%';
      acosEl.className = 'kpi-value ' + (acos <= 26 ? 'good' : acos <= 35 ? 'warn' : 'bad');
      document.getElementById('roasVal').innerText = roas.toFixed(2) + 'x';
      const profitEl = document.getElementById('profitVal');
      profitEl.innerText = (netProfitDelta >= 0 ? '+$' : '-$') + Math.abs(netProfitDelta).toLocaleString();
      profitEl.className = 'kpi-value ' + (netProfitDelta >= 0 ? 'good' : 'bad');
      document.getElementById('healthBar').style.transform = 'scaleX(' + Math.max(0.1, Math.min(1, (110 - acos * 1.8) / 100)) + ')';
      document.getElementById('summaryText').innerText =
        '预计月点击 ' + estClicks + ' 次，广告出单 ' + estOrders + ' 单，月广告花费 $' + Math.round(estSpend).toLocaleString() + '。';
    }
    bidSlider.addEventListener('input', recalc);
    cvrSlider.addEventListener('input', recalc);
    recalc();
  </script>
</body>
</html>`;
}
