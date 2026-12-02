function css(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function prepare(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(rect.width * dpr));
  canvas.height = Math.max(1, Math.floor(rect.height * dpr));
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  canvas.__hits = [];
  bindInteractions(canvas);
  return { ctx, width: rect.width, height: rect.height };
}

function getTooltip() {
  let tip = document.querySelector('#chartTooltip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'chartTooltip';
    tip.className = 'chart-tooltip';
    tip.hidden = true;
    document.body.append(tip);
  }
  return tip;
}

function bindInteractions(canvas) {
  if (canvas.__bound) return;
  canvas.__bound = true;
  let raf = 0;

  const findHit = event => {
    const hits = canvas.__hits || [];
    if (!hits.length) return null;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    for (let i = hits.length - 1; i >= 0; i--) {
      const h = hits[i];
      if (h.type === 'circle') {
        const dx = x - h.x;
        const dy = y - h.y;
        const dist = Math.hypot(dx, dy);
        if (dist <= h.rMax && dist >= (h.rMin || 0)) {
          if (h.a0 != null && h.a1 != null) {
            let ang = Math.atan2(dy, dx);
            if (ang < -Math.PI / 2) ang += Math.PI * 2;
            if (ang >= h.a0 && ang <= h.a1) return h;
          } else {
            return h;
          }
        }
      } else if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) {
        return h;
      }
    }
    return null;
  };

  canvas.addEventListener('pointermove', event => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const hit = findHit(event);
      const tip = getTooltip();
      if (!hit) {
        tip.hidden = true;
        canvas.style.cursor = 'default';
        return;
      }
      canvas.style.cursor = hit.onClick ? 'pointer' : 'crosshair';
      tip.innerHTML = '';
      const strong = document.createElement('strong');
      strong.textContent = hit.title;
      const small = document.createElement('small');
      small.textContent = hit.detail;
      tip.append(strong, small);
      tip.hidden = false;
      const left = Math.min(window.innerWidth - 200, Math.max(8, event.clientX + 12));
      const top = Math.max(8, event.clientY - 48);
      tip.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    });
  });

  canvas.addEventListener('pointerleave', () => {
    getTooltip().hidden = true;
    canvas.style.cursor = 'default';
  });

  canvas.addEventListener('click', event => {
    const hit = findHit(event);
    if (hit?.onClick) hit.onClick();
  });
}

function noData(ctx) {
  ctx.fillStyle = css('--muted');
  ctx.font = '13px system-ui';
  ctx.fillText('No data yet for this period', 12, 26);
}

function shortMoney(paise) {
  const value = (Number(paise) || 0) / 100;
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs >= 100000) return `${sign}₹${(abs / 100000).toFixed(abs >= 1000000 ? 0 : 1)}L`;
  if (abs >= 1000) return `${sign}₹${(abs / 1000).toFixed(abs >= 10000 ? 0 : 1)}k`;
  return `${sign}₹${Math.round(abs)}`;
}

function fullMoney(paise) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format((Number(paise) || 0) / 100);
}

export function cumulativePaceChart(canvas, { daily = [], prevDaily = [], monthKey, asOfDay, limitPaise = 0, onSelectDate }) {
  const { ctx, width, height } = prepare(canvas);
  const [y, m] = monthKey.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const dailyMap = new Map(daily.map(item => [Number(String(item.date).slice(8, 10)), Number(item.total_paise) || 0]));
  const prevMap = new Map(prevDaily.map(item => [Number(item.day), Number(item.total_paise) || 0]));

  if (!daily.length && !prevDaily.length && !limitPaise) return noData(ctx);

  const curCum = [];
  const prevCum = [];
  let runCur = 0;
  let runPrev = 0;
  const maxCurDay = Math.min(daysInMonth, Math.max(1, asOfDay || daysInMonth));
  for (let d = 1; d <= daysInMonth; d++) {
    runPrev += prevMap.get(d) || 0;
    prevCum.push(runPrev);
    if (d <= maxCurDay) {
      runCur += dailyMap.get(d) || 0;
      curCum.push(runCur);
    }
  }

  const max = Math.max(
    ...(curCum.length ? curCum : [0]),
    ...(prevCum.length ? prevCum : [0]),
    limitPaise || 0,
    1,
  );
  const pad = { left: 48, right: 14, top: 16, bottom: 28 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  ctx.font = '11px system-ui';
  ctx.fillStyle = css('--muted');
  ctx.strokeStyle = css('--line');
  ctx.lineWidth = 1;

  for (let i = 0; i < 4; i++) {
    const gy = pad.top + (i / 3) * plotH;
    ctx.beginPath();
    ctx.moveTo(pad.left, gy);
    ctx.lineTo(width - pad.right, gy);
    ctx.stroke();
    ctx.fillText(shortMoney(max * (1 - i / 3)), 4, gy + 4);
  }

  const xForDay = d => pad.left + ((d - 1) / Math.max(daysInMonth - 1, 1)) * plotW;
  const yForVal = v => pad.top + plotH - (Math.max(0, v) / max) * plotH;

  if (limitPaise > 0) {
    const ly = yForVal(limitPaise);
    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = css('--warning');
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pad.left, ly);
    ctx.lineTo(width - pad.right, ly);
    ctx.stroke();
    ctx.fillStyle = css('--warning');
    ctx.fillText(`Limit ${shortMoney(limitPaise)}`, pad.left + 6, Math.max(pad.top + 11, ly - 5));
    ctx.restore();
  }

  if (prevCum.some(v => v > 0)) {
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = css('--muted-2');
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    prevCum.forEach((v, i) => {
      const px = xForDay(i + 1);
      const py = yForVal(v);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
  }

  if (curCum.length) {
    const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
    grad.addColorStop(0, css('--brand-soft'));
    grad.addColorStop(1, 'transparent');
    ctx.beginPath();
    ctx.moveTo(xForDay(1), pad.top + plotH);
    curCum.forEach((v, i) => ctx.lineTo(xForDay(i + 1), yForVal(v)));
    ctx.lineTo(xForDay(curCum.length), pad.top + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    curCum.forEach((v, i) => {
      const px = xForDay(i + 1);
      const py = yForVal(v);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = css('--brand');
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  const slotW = plotW / daysInMonth;
  for (let d = 1; d <= daysInMonth; d++) {
    const px = xForDay(d);
    const dayAmt = dailyMap.get(d) || 0;
    const cumVal = d <= curCum.length ? curCum[d - 1] : null;
    const prevVal = prevCum[d - 1] || 0;
    const dateStr = `${monthKey}-${String(d).padStart(2, '0')}`;
    const detailParts = [];
    if (cumVal !== null) detailParts.push(`Spent ${fullMoney(dayAmt)} · Cum ${fullMoney(cumVal)}`);
    if (prevVal > 0) detailParts.push(`Prev mo ${fullMoney(prevVal)}`);
    canvas.__hits.push({
      x: px - slotW / 2,
      y: pad.top,
      w: Math.max(8, slotW),
      h: plotH,
      title: dateStr,
      detail: detailParts.join(' · ') || 'No spend',
      onClick: dayAmt && onSelectDate ? () => onSelectDate(dateStr) : null,
    });
  }

  ctx.fillStyle = css('--muted');
  ctx.textAlign = 'center';
  for (const d of [1, 8, 15, 22, daysInMonth]) {
    ctx.fillText(String(d), xForDay(d), height - 8);
  }
  ctx.textAlign = 'left';
}

export function donutChart(canvas, items, onSelect) {
  const { ctx, width, height } = prepare(canvas);
  const positive = (items || []).filter(item => Number(item.total_paise) > 0);
  if (!positive.length) return noData(ctx);

  const top = positive.slice(0, 7);
  if (positive.length > 7) {
    const rest = positive.slice(7).reduce((s, x) => s + (Number(x.total_paise) || 0), 0);
    if (rest > 0) top.push({ id: '', name: 'Other items', total_paise: rest });
  }
  const total = top.reduce((sum, item) => sum + (Number(item.total_paise) || 0), 0);
  if (!total) return noData(ctx);

  const palette = ['--chart1', '--chart2', '--chart3', '--chart4', '--chart5', '--chart6', '--chart7', '--chart8'];
  const centerX = Math.min(width * 0.3, 130);
  const centerY = height / 2;
  const radius = Math.min(76, height * 0.36, width * 0.21);
  const inner = radius * 0.62;
  let angle = -Math.PI / 2;

  top.forEach((item, index) => {
    const slice = ((Number(item.total_paise) || 0) / total) * Math.PI * 2;
    const color = css(palette[index % palette.length]);
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, angle, angle + slice);
    ctx.arc(centerX, centerY, inner, angle + slice, angle, true);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();

    const pct = Math.round(((Number(item.total_paise) || 0) / total) * 100);
    canvas.__hits.push({
      type: 'circle',
      x: centerX,
      y: centerY,
      rMin: inner,
      rMax: radius,
      a0: angle,
      a1: angle + slice,
      title: item.name,
      detail: `${fullMoney(item.total_paise)} (${pct}%)`,
      onClick: item.id && onSelect ? () => onSelect(item) : null,
    });
    angle += slice;
  });

  ctx.fillStyle = css('--text');
  ctx.font = '700 15px system-ui';
  ctx.textAlign = 'center';
  ctx.fillText(shortMoney(total), centerX, centerY + 5);

  const startX = Math.max(centerX + radius + 20, width * 0.52);
  ctx.textAlign = 'left';
  ctx.font = '11px system-ui';
  top.slice(0, 6).forEach((item, index) => {
    const y = 24 + index * 32;
    const pct = Math.round(((Number(item.total_paise) || 0) / total) * 100);
    ctx.fillStyle = css(palette[index % palette.length]);
    ctx.fillRect(startX, y - 9, 9, 9);
    ctx.fillStyle = css('--text');
    ctx.fillText(`${String(item.name || '').slice(0, 15)} (${pct}%)`, startX + 15, y);
    ctx.fillStyle = css('--muted');
    ctx.fillText(shortMoney(item.total_paise), startX + 15, y + 13);
  });
}

export function cashflowTrendChart(canvas, items, onSelectMonth) {
  const { ctx, width, height } = prepare(canvas);
  if (!items?.length) return noData(ctx);

  const maxBar = Math.max(...items.flatMap(item => [Number(item.income_paise) || 0, Number(item.expense_paise) || 0]), 1);
  const pad = { left: 48, right: 14, top: 18, bottom: 30 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  ctx.font = '10px system-ui';
  ctx.strokeStyle = css('--line');
  ctx.fillStyle = css('--muted');

  for (let i = 0; i < 4; i++) {
    const y = pad.top + (i / 3) * plotH;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
    ctx.fillText(shortMoney(maxBar * (1 - i / 3)), 2, y + 4);
  }

  const slot = plotW / items.length;
  const barWidth = Math.max(6, Math.min(20, slot * 0.25));
  const netPoints = [];

  items.forEach((item, index) => {
    const center = pad.left + slot * (index + 0.5);
    const inc = Number(item.income_paise) || 0;
    const exp = Number(item.expense_paise) || 0;
    const net = Number(item.net_paise) || (inc - exp);
    const incH = (inc / maxBar) * plotH;
    const expH = (exp / maxBar) * plotH;

    ctx.fillStyle = css('--positive');
    ctx.fillRect(center - barWidth - 2, pad.top + plotH - incH, barWidth, incH);
    ctx.fillStyle = css('--danger');
    ctx.fillRect(center + 2, pad.top + plotH - expH, barWidth, expH);

    const netY = pad.top + plotH - (Math.max(0, net) / maxBar) * plotH;
    netPoints.push({ x: center, y: netY, net });

    ctx.fillStyle = css('--muted');
    ctx.textAlign = 'center';
    ctx.fillText(String(item.name || item.month || '').slice(0, 3), center, height - 9);

    canvas.__hits.push({
      x: pad.left + slot * index,
      y: pad.top,
      w: slot,
      h: plotH,
      title: item.month,
      detail: `In ${fullMoney(inc)} · Out ${fullMoney(exp)} · Net ${net >= 0 ? '+' : ''}${fullMoney(net)}`,
      onClick: onSelectMonth ? () => onSelectMonth(item.month) : null,
    });
  });

  ctx.beginPath();
  netPoints.forEach((pt, idx) => (idx ? ctx.lineTo(pt.x, pt.y) : ctx.moveTo(pt.x, pt.y)));
  ctx.strokeStyle = css('--brand');
  ctx.lineWidth = 2;
  ctx.stroke();

  netPoints.forEach(pt => {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = pt.net >= 0 ? css('--brand') : css('--danger');
    ctx.fill();
  });
  ctx.textAlign = 'left';
}

export function horizontalBarChart(canvas, items, onSelect) {
  const { ctx, width, height } = prepare(canvas);
  if (!items?.length) return noData(ctx);

  const data = items.slice(0, 7);
  const max = Math.max(...data.map(item => Number(item.total_paise) || 0), 1);
  const left = Math.min(115, width * 0.35);
  const right = 60;
  const rowHeight = Math.max(26, (height - 12) / data.length);
  ctx.font = '11px system-ui';

  data.forEach((item, index) => {
    const y = 8 + index * rowHeight;
    const barW = Math.max(2, ((Number(item.total_paise) || 0) / max) * (width - left - right));
    ctx.fillStyle = css('--muted');
    ctx.fillText(String(item.name || '').slice(0, 15), 4, y + 14);
    ctx.fillStyle = css('--line');
    ctx.fillRect(left, y + 3, width - left - right, 12);
    ctx.fillStyle = css('--brand');
    ctx.fillRect(left, y + 3, barW, 12);
    ctx.fillStyle = css('--text');
    ctx.textAlign = 'right';
    ctx.fillText(shortMoney(item.total_paise), width - 2, y + 13);
    ctx.textAlign = 'left';

    canvas.__hits.push({
      x: 0,
      y,
      w: width,
      h: rowHeight,
      title: item.name,
      detail: fullMoney(item.total_paise),
      onClick: item.id && onSelect ? () => onSelect(item) : null,
    });
  });
}

export function weekdayBarChart(canvas, items) {
  const { ctx, width, height } = prepare(canvas);
  if (!items?.length || items.every(x => !x.total_paise)) return noData(ctx);

  const max = Math.max(...items.map(x => Number(x.total_paise) || 0), 1);
  const pad = { left: 42, right: 10, top: 14, bottom: 26 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const slot = plotW / items.length;
  const barW = Math.max(12, Math.min(34, slot * 0.56));
  ctx.font = '11px system-ui';
  ctx.strokeStyle = css('--line');
  ctx.fillStyle = css('--muted');

  for (let i = 0; i < 3; i++) {
    const y = pad.top + (i / 2) * plotH;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
    ctx.fillText(shortMoney(max * (1 - i / 2)), 2, y + 4);
  }

  items.forEach((item, idx) => {
    const val = Number(item.total_paise) || 0;
    const h = (val / max) * plotH;
    const x = pad.left + slot * idx + (slot - barW) / 2;
    const y = pad.top + plotH - h;
    ctx.fillStyle = item.day === 0 || item.day === 6 ? css('--chart4') : css('--brand');
    ctx.fillRect(x, y, barW, h);
    ctx.fillStyle = css('--muted');
    ctx.textAlign = 'center';
    ctx.fillText(item.name, pad.left + slot * (idx + 0.5), height - 8);

    canvas.__hits.push({
      x: pad.left + slot * idx,
      y: pad.top,
      w: slot,
      h: plotH,
      title: item.name,
      detail: `${fullMoney(val)} across ${item.count || 0} tx`,
    });
  });
  ctx.textAlign = 'left';
}
