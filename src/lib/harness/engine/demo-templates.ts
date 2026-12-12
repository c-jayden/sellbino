/** 带有刻意 Bug 的初版沙盒代码（演示沙盒探针捕获 Runtime Error -> 自动自愈闭环） */
export function buildBuggySimulatorCode(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <style>
    body { padding: 16px; margin: 0; font: 14px system-ui, sans-serif; color: var(--sb-text-muted); }
  </style>
</head>
<body>
  <div id="result" role="status">正在试算广告利润…</div>
  <script>
    // 刻意模拟 LLM 生成代码时常见的空指针/未定义属性 Bug，触发沙盒异常探针
    const campaignData = { sku: 'SB-ERG-MOUSE-01', price: 39.99, adSpend: 3185.6 };
    const target = campaignData.metrics.projectedAcos.toFixed(1);
    document.getElementById('result').innerText = '预计 ACOS: ' + target + '%';
  </script>
</body>
</html>`;
}

/** 修复后的演示模拟器。独立 iframe 从宿主接收明暗主题和设计变量。 */
export function buildHealedSimulatorCode(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <style>
    * { box-sizing: border-box; }
    body { min-height: 100vh; background: var(--sb-card-bg); margin: 0; padding: clamp(14px, 5vw, 24px); font: 13px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; font-variant-numeric: tabular-nums; }
    dl { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin: 0 0 20px; }
    dt, p { color: var(--sb-text-muted); }
    dd { font-size: 20px; font-weight: 600; margin: 2px 0 0; }
    .profit { grid-column: 1 / -1; }
    .profit dd { font-size: 32px; line-height: 1.25; }
    .good { color: var(--sb-success); }
    .warn { color: var(--sb-warn); }
    .bad { color: var(--sb-danger); }
    .controls { padding: 18px 0 8px; border-block: 1px solid var(--sb-divider); }
    label { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 6px; }
    output { font-weight: 600; color: var(--sb-accent); }
    input { display: block; width: 100%; height: 36px; cursor: pointer; margin: 0; accent-color: var(--sb-accent); }
    input + label { margin-top: 12px; }
    input:hover { accent-color: color-mix(in srgb, var(--sb-accent), var(--sb-text) 15%); }
    input:focus-visible { outline: 2px solid var(--sb-accent); outline-offset: 2px; }
    p { margin: 16px 0 0; line-height: 1.7; text-wrap: balance; }
  </style>
</head>
<body>
  <dl>
    <div class="profit"><dt>预计月净利润变化</dt><dd id="profitVal">—</dd></div>
    <div><dt>预计 ACOS</dt><dd id="acosVal">—</dd></div>
    <div><dt>预计 ROAS</dt><dd id="roasVal">—</dd></div>
  </dl>
  <div class="controls">
    <label for="bidSlider">CPC 竞价（原价 $1.85）<output id="bidLabel" for="bidSlider"></output></label>
    <input id="bidSlider" type="range" min="0.80" max="2.20" step="0.05" value="1.35" />
    <label for="cvrSlider">广告转化率（CVR）<output id="cvrLabel" for="cvrSlider"></output></label>
    <input id="cvrSlider" type="range" min="8" max="20" step="0.4" value="12.8" />
  </div>
  <p id="summaryText"></p>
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
      acosEl.className = acos <= 26 ? 'good' : acos <= 35 ? 'warn' : 'bad';
      document.getElementById('roasVal').innerText = roas.toFixed(2) + 'x';
      const profitEl = document.getElementById('profitVal');
      profitEl.innerText = (netProfitDelta >= 0 ? '+$' : '-$') + Math.abs(netProfitDelta).toLocaleString();
      profitEl.className = netProfitDelta >= 0 ? 'good' : 'bad';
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
