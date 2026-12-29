function buildResellerStats(items, sales, options, profitForSale) {
  const byId = new Map(items.map(item => [item.id, item]));
  const today = options.today;
  const end = Date.parse(today + "T00:00:00Z");
  const start = options.days === null ? -Infinity : end - (options.days - 1) * 86400000;
  const products = new Map();
  const categories = new Map();
  const marketplaces = new Map();
  const months = new Map();
  const daily = new Map();
  let firstRecordedSale = Infinity;
  const totals = {
    sales: 0, units: 0, revenue: 0, profit: 0, cost: 0, etsyAds: 0, etsyAdsKnown: 0, etsySales: 0, completeSales: 0,
    completeUnits: 0, completeRevenue: 0, speedUnits: 0, speedDays: 0, invalidDates: 0,
  };

  function group(map, key, name) {
    if (!map.has(key)) map.set(key, {
      name, units: 0, revenue: 0, profit: 0, completeSales: 0, completeUnits: 0,
      sales: 0, speedUnits: 0, speedDays: 0,
    });
    return map.get(key);
  }
  function calendarDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const time = Date.parse(value + "T00:00:00Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
  }
  for (const sale of sales) {
    const marketplace = sale.marketplace || "Unspecified";
    if (options.marketplace !== "all" && options.marketplace !== marketplace) continue;
    const sold = calendarDate(sale.saleDate);
    if (sold === null || sold > end) { totals.invalidDates++; continue; }
    if (sold < start) continue;
    const item = byId.get(sale.itemId);
    const quantity = Number(sale.quantity);
    const revenue = Number(sale.salePrice);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || !Number.isFinite(revenue)) continue;
    const title = String(item?.title || "Unknown item").trim();
    const category = String(item?.category || "Uncategorized").trim() || "Uncategorized";
    const titleKey = title.normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
    const profit = profitForSale(sale, item);
    const complete = profit !== null && Number.isFinite(profit);
    const listed = calendarDate(item?.listingDate);
    const days = listed !== null && listed <= sold ? (sold - listed) / 86400000 : null;
    const groups = [
      group(products, titleKey, title), group(categories, category.toLowerCase(), category),
      group(marketplaces, marketplace, marketplace), group(months, sale.saleDate.slice(0, 7), sale.saleDate.slice(0, 7)),
      group(daily, sale.saleDate, sale.saleDate),
    ];
    firstRecordedSale = Math.min(firstRecordedSale, sold);
    totals.sales++;
    totals.units += quantity;
    totals.revenue += revenue;
    if (marketplace.toLowerCase() === 'etsy') { totals.etsySales++; if (sale.etsyAdBreakdown && Number.isFinite(sale.etsyAdBreakdown.advertising)) { totals.etsyAds += sale.etsyAdBreakdown.advertising; totals.etsyAdsKnown++; } }
    if (complete) {
      totals.profit += profit;
      totals.cost += Number(sale.purchaseCostAllocated);
      totals.completeRevenue += revenue + Number(sale.shippingCharged || 0);
      totals.completeSales++;
      totals.completeUnits += quantity;
    }
    if (days !== null) {
      totals.speedDays += days * quantity;
      totals.speedUnits += quantity;
    }
    for (const entry of groups) {
      entry.sales++;
      entry.units += quantity;
      entry.revenue += revenue;
      if (complete) {
        entry.profit += profit;
        entry.completeSales++;
        entry.completeUnits += quantity;
      }
      if (days !== null) {
        entry.speedDays += days * quantity;
        entry.speedUnits += quantity;
      }
    }
  }
  const rangeStart = options.days === null ? firstRecordedSale : start;
  const validRange = Number.isFinite(rangeStart) && Number.isFinite(end) && rangeStart <= end;
  const dateKey = time => new Date(time).toISOString().slice(0, 10);
  const monthIndex = time => { const date = new Date(time); return date.getUTCFullYear() * 12 + date.getUTCMonth(); };
  const timeSeries = {
    start: validRange ? rangeStart : null, end: validRange ? end : null,
    startDate: validRange ? dateKey(rangeStart) : null, endDate: validRange ? dateKey(end) : null,
    dayCount: validRange ? Math.floor((end - rangeStart) / 86400000) + 1 : 0,
    monthCount: validRange ? monthIndex(end) - monthIndex(rangeStart) + 1 : 0,
    daily, monthly: months, totals,
  };
  return { totals, products: [...products.values()], categories: [...categories.values()],
    marketplaces: [...marketplaces.values()], months: [...months.values()], timeSeries };
}

/* Calendar averages include zero-sale periods. Historical all-time starts at
   the earliest qualifying recorded sale; fixed windows include the entire window. */
function resellerTimeAverage(series, grain) {
  const periods = grain === "day" ? series.dayCount : series.monthCount;
  const t = series.totals;
  return {
    periods,
    sales: periods ? t.sales / periods : null, units: periods ? t.units / periods : null,
    revenue: periods ? t.revenue / periods : null,
    profit: periods && (!t.sales || t.completeSales) ? t.profit / periods : null,
    pendingSales: t.sales - t.completeSales,
  };
}
function resellerTimeRows(series, grain, maxRows) {
  const count = grain === "day" ? series.dayCount : series.monthCount;
  const validLimit = Number.isSafeInteger(maxRows) && maxRows > 0 ? maxRows : 0;
  const rows = [], ending = new Date(series.end);
  if (!count) return rows;
  const monthIndex = ending.getUTCFullYear() * 12 + ending.getUTCMonth();
  // setUTCFullYear avoids the Date.UTC special treatment of years 0 through 99.
  const monthStart = index => { const d = new Date(0); d.setUTCFullYear(Math.floor(index / 12), ((index % 12) + 12) % 12, 1); return d.getTime(); };
  for (let offset = 0; offset < Math.min(count, validLimit); offset++) {
    const time = grain === "day" ? series.end - offset * 86400000 : monthStart(monthIndex - offset);
    const date = new Date(time).toISOString().slice(0, 10);
    const key = grain === "day" ? date : date.slice(0, 7);
    const entry = (grain === "day" ? series.daily : series.monthly).get(key) ||
      { name: key, sales: 0, units: 0, revenue: 0, profit: 0, completeSales: 0, completeUnits: 0 };
    const next = grain === "day" ? time + 86400000 : monthStart(monthIndex - offset + 1);
    const fullDays = (next - time) / 86400000;
    const coveredDays = (Math.min(next - 86400000, series.end) - Math.max(time, series.start)) / 86400000 + 1;
    rows.push({ ...entry, key, coveredDays, partial: coveredDays < fullDays });
  }
  return rows;
}

(() => {
  const page = document.getElementById("statsPage");
  const home = document.getElementById("homePage");
  const period = document.getElementById("statsPeriod");
  const marketplace = document.getElementById("statsMarketplace");
  const summary = document.getElementById("statsSummary");
  const reports = document.getElementById("statsReports");
  const coverage = document.getElementById("statsCoverage");
  const timeMetrics = document.createElement("section");
  timeMetrics.className = "sales-time-metrics panel";
  timeMetrics.hidden = true;
  summary.after(timeMetrics);
  const timeStyle = document.createElement("style");
  timeStyle.textContent = `
.sales-time-metrics[hidden]{display:none!important}.sales-time-metrics{margin:0 0 20px;padding:16px;min-width:0}
.sales-time-metrics h2{margin:0 0 8px;font-size:1.2rem}.sales-time-metrics .time-note{margin:6px 0 14px;color:var(--muted);font-size:.82rem;line-height:1.55}
.sales-average-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-bottom:16px}
.sales-average-card{border:1px solid var(--line);background:var(--panel2);border-radius:12px;padding:14px;min-width:0}
.sales-average-card h3{font-size:1rem;margin:0 0 10px}.sales-average-card .time-values{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 12px}
.sales-average-card .time-values div{min-width:0;display:grid;gap:4px}.sales-average-card .time-values span{color:var(--muted);font-size:.78rem}.sales-average-card .time-values strong{font-size:1.12rem;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.sales-time-tables{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.sales-time-tables>div{min-width:0}.sales-time-tables .stats-table-scroll{max-height:420px;overflow:auto}.sales-time-tables .stats-table-scroll thead th{position:sticky;top:0;z-index:1}.sales-time-tables .time-more{margin:8px 0 0}.sales-time-tables .stats-report tbody th{min-width:118px}
@media(max-width:1050px){.sales-time-tables{grid-template-columns:1fr}}@media(max-width:640px){.sales-average-grid{grid-template-columns:1fr}.sales-time-metrics{padding:12px}.sales-average-card{padding:12px}}
`;
  document.head.append(timeStyle);
  const escape = escapeHtml;
  const salesPanel = document.getElementById("salesList").closest("section");
  const salesHomeMarker = document.createComment("sales panel home position");
  salesPanel.before(salesHomeMarker);
  const salesPage = document.createElement("section");
  salesPage.id = "marketplaceSalesPage";
  salesPage.className = "shell hidden";
  salesPage.innerHTML = '<div class="stats-heading"><div><a id="marketplaceSalesBack" href="#stats">← Back to stats</a><h1 tabindex="-1" id="marketplaceSalesTitle"></h1></div><label class="marketplace-stats-period">Sales period<select id="marketplaceSalesPeriod"><option value="all">All time</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option></select></label></div><p id="marketplaceSalesRevenue" role="status"></p>';
  page.after(salesPage);
  const drillPeriod = salesPage.querySelector("#marketplaceSalesPeriod");
  const drillRevenue = salesPage.querySelector("#marketplaceSalesRevenue");
  let lastSalesScope = null;
  function openSalesPage(platform, selectedPeriod, from) {
    location.hash = new URLSearchParams({sales:platform,days:selectedPeriod,from}).toString();
  }
  function renderSalesHeader(scope) {
    const records = data.sales.filter(s => salesInStatsScope(s,scope,localToday()));
    const total = records.reduce((sum,s)=>sum+Number(s.salePrice||0),0);
    drillRevenue.textContent = ready ? money(total)+" item revenue · "+number(records.length)+" sale records" : (session?"Loading your sales…":"Sign in to see sales.");
  }
  drillPeriod.addEventListener("change",()=>{
    const scope=statsSalesRoute();
    if(scope)openSalesPage(scope.platform,drillPeriod.value,scope.from);
  });
  const number = value => new Intl.NumberFormat().format(value);
  const days = entry => entry.speedUnits ? (entry.speedDays / entry.speedUnits).toFixed(1) + " days" : "—";
  const profit = entry => entry.completeSales ? money(entry.profit) : "Pending costs";
  const marketplacePopup = document.createElement("dialog");
  marketplacePopup.className = "modal marketplace-stats-popup";
  marketplacePopup.setAttribute("aria-labelledby", "marketplaceStatsTitle");
  marketplacePopup.innerHTML = '<div class="marketplace-stats-content"><div class="stats-heading"><h2 id="marketplaceStatsTitle"></h2><button type="button" class="secondary" data-close-marketplace-stats>Close</button></div><label class="marketplace-stats-period">Sales period<select><option value="all">All time</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option></select></label><p class="marketplace-stats-coverage" role="status"></p><div class="stats-kpis"></div><section class="sales-time-metrics panel" hidden></section><div class="stats-grid"></div></div>';
  document.body.append(marketplacePopup);
  const popupPeriod = marketplacePopup.querySelector("select");
  let popupMarketplace = null;
  marketplacePopup.querySelector("[data-close-marketplace-stats]").onclick = () => marketplacePopup.close();

  function localToday() {
    const date = new Date();
    return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  }

  function renderMarketplacePopup() {
    if (!marketplacePopup.open) return;
    marketplacePopup.querySelector("#marketplaceStatsTitle").textContent = popupMarketplace + " stats";
    const popupSummary = marketplacePopup.querySelector(".stats-kpis");
    const popupReports = marketplacePopup.querySelector(".stats-grid");
    const popupTimeMetrics = marketplacePopup.querySelector(".sales-time-metrics");
    const popupCoverage = marketplacePopup.querySelector(".marketplace-stats-coverage");
    if (!ready) {
      popupSummary.replaceChildren();
      popupReports.replaceChildren();
      popupTimeMetrics.hidden = true;
      popupTimeMetrics.replaceChildren();
      popupCoverage.textContent = session ? "Loading your sales…" : "Sign in to see your sales stats.";
      return;
    }
    const sales = data.sales.map(sale => ({ ...sale, marketplace: normalizeSalePlatform(sale.marketplace) || sale.marketplace }));
    const stats = buildResellerStats(data.items, sales, {
      today: localToday(), days: popupPeriod.value === "all" ? null : Number(popupPeriod.value), marketplace: popupMarketplace,
    }, saleProfit);
    const total = stats.totals;
    renderTimeMetrics(popupTimeMetrics, stats);
    popupCoverage.textContent = number(total.sales) + " " + popupMarketplace + " sale records · " +
      number(total.completeSales) + " with complete costs · " + number(total.speedUnits) + " units with listing dates.";
    const cards = [
      ["Total sales", money(total.revenue), "Item revenue, excluding shipping and tax"],
      ["Units sold", number(total.units), number(total.sales) + " sale records"],
      ...(total.etsySales ? [["Etsy Offsite Ads", total.etsyAdsKnown ? money(total.etsyAds) : "Unavailable", number(total.etsyAdsKnown) + " of " + number(total.etsySales) + " Etsy sales with verified fee breakdowns; included in platform fees"]] : []),
      ["Known net profit", total.completeSales ? money(total.profit) : "Pending costs", "After purchase cost, shipping, and recorded fees"],
      ["Average time to sell", days(total), "Listing date to sale, weighted by units"],
      ["Profit per unit", total.completeUnits ? money(total.profit / total.completeUnits) : "—", "Across sales with complete costs"],
      ["Return on cost", total.cost > 0 ? (total.profit / total.cost * 100).toFixed(1) + "%" : "—", "Known net profit ÷ allocated purchase cost"],
    ];
    popupSummary.innerHTML = cards.map(([label, value, note],index) => '<article><span>' + escape(label) +
      '</span><strong>' + escape(value) + '</strong><small>' + escape(note) + '</small>' +
      (index===0?'<button type="button" class="secondary" data-popup-sales>View all sales</button>':'')+'</article>').join("");
    popupSummary.querySelector("[data-popup-sales]").onclick=()=>{marketplacePopup.close();openSalesPage(popupMarketplace,popupPeriod.value,"home");};
    const best = [...stats.products].sort((a, b) => b.units - a.units || b.revenue - a.revenue).slice(0, 10);
    const quickest = stats.products.filter(entry => entry.speedUnits)
      .sort((a, b) => a.speedDays / a.speedUnits - b.speedDays / b.speedUnits || b.speedUnits - a.speedUnits).slice(0, 10);
    const profitable = stats.products.filter(entry => entry.completeSales).sort((a, b) => b.profit - a.profit).slice(0, 10);
    popupReports.innerHTML =
      table("Best sellers", "Items ranked by total units sold.", ["Item", "Units", "Revenue"],
        best.map(entry => [entry.name, number(entry.units), money(entry.revenue)])) +
      table("Quickest sellers", "Only sales with recorded listing dates.", ["Item", "Avg. days", "Dated units"],
        quickest.map(entry => [entry.name, days(entry), number(entry.speedUnits)])) +
      table("Most profit", "Sales with complete recorded costs and expenses.", ["Item", "Net profit", "Complete units"],
        profitable.map(entry => [entry.name, profit(entry), number(entry.completeUnits)])) +
      table("Categories", "Item categories for this marketplace.", ["Category", "Units", "Revenue", "Known profit"],
        stats.categories.sort((a, b) => b.units - a.units).slice(0, 10)
          .map(entry => [entry.name, number(entry.units), money(entry.revenue), profit(entry)]));
  }
  document.getElementById("kpis").addEventListener("click", event => {
    const card = event.target.closest("[data-marketplace-stats]");
    if (!card) return;
    openSalesPage(card.dataset.marketplaceStats,"all","home");
  });
  popupPeriod.addEventListener("change", renderMarketplacePopup);

  function table(title, description, columns, rows) {
    return '<article class="stats-report"><h2>' + escape(title) + '</h2><p>' + escape(description) +
      '</p><div class="stats-table-scroll"><table><thead><tr>' +
      columns.map(label => '<th scope="col">' + escape(label) + '</th>').join("") +
      '</tr></thead><tbody>' + (rows.length ? rows.map(cells => '<tr>' +
        cells.map((cell, index) => index === 0 ? '<th scope="row">' + escape(cell) + '</th>' : '<td>' + escape(cell) + '</td>').join("") +
      '</tr>').join("") : '<tr><td colspan="' + columns.length + '">No qualifying sales in this period.</td></tr>') +
      '</tbody></table></div></article>';
  }
  const timeLimitState = new WeakMap();
  const averageCount = value => value === null ? "—" : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 1 }).format(value);
  const averageMoney = value => value === null ? "—" : money(value);
  const dateLabel = (key, grain) => new Date((grain === "month" ? key + "-01" : key) + "T00:00:00Z")
    .toLocaleDateString(undefined, grain === "month" ? { month: "short", year: "numeric", timeZone: "UTC" } : { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  function renderTimeMetrics(host, stats) {
    const series = stats.timeSeries;
    host.hidden = false;
    const key = series.startDate + "|" + series.endDate;
    let state = timeLimitState.get(host);
    if (!state || state.key !== key) { state = { key, day: 30, month: 12 }; timeLimitState.set(host, state); }
    const card = (grain, title) => {
      const avg = resellerTimeAverage(series, grain);
      const metrics = [
        ["Sale records", averageCount(avg.sales)], ["Units sold", averageCount(avg.units)],
        ["Item revenue", averageMoney(avg.revenue)], ["Known net profit", avg.periods && avg.profit === null ? "Pending costs" : averageMoney(avg.profit)],
      ];
      return '<article class="sales-average-card"><h3>' + escape(title) + '</h3><div class="time-values">' +
        metrics.map(([label, value]) => '<div><span>' + escape(label) + '</span><strong>' + escape(value) + '</strong></div>').join("") +
        '</div><p class="time-note">Across ' + number(avg.periods) + ' calendar ' + (grain === "day" ? "days" : "months") + '</p></article>';
    };
    const span = series.dayCount ? dateLabel(series.startDate, "day") + " – " + dateLabel(series.endDate, "day") : "No qualifying sales history for this selection.";
    const pending = series.totals.sales - series.totals.completeSales;
    host.innerHTML = '<h2>Sales averages</h2><p class="time-note">' + escape(span) +
      '</p><div class="sales-average-grid">' + card("day", "Daily average") + card("month", "Monthly average") + '</div>' +
      '<p class="time-note">Averages include zero-sale calendar days and months. All time starts at the first qualifying recorded sale; partial months count as calendar months. Item revenue excludes shipping and tax.' +
      (pending ? ' Known profit is incomplete: ' + number(pending) + ' sale records have pending costs or fees.' : '') +
      '</p><div class="sales-time-tables"><div data-time-grain="day"></div><div data-time-grain="month"></div></div>';
    function paint(grain) {
      const slot = host.querySelector('[data-time-grain="' + grain + '"]');
      const count = grain === "day" ? series.dayCount : series.monthCount;
      const step = grain === "day" ? 30 : 12;
      const entries = resellerTimeRows(series, grain, state[grain]);
      const rowProfit = entry => entry.sales === 0 ? money(0) : entry.completeSales ? money(entry.profit) + (entry.completeSales < entry.sales ? " (partial)" : "") : "Pending costs";
      const columns = [grain === "day" ? "Date" : "Month", "Sales", "Units", "Revenue", "Avg. sale", "Known profit"];
      slot.innerHTML = table(grain === "day" ? "Daily sales breakdown" : "Monthly sales breakdown",
        (count ? "Showing " + number(entries.length) + " of " + number(count) + " calendar " + (grain === "day" ? "days" : "months") + ". " : "") + "Avg. sale = item revenue per sale record.",
        columns, entries.map(entry => [
          dateLabel(entry.key, grain) + (entry.partial ? " · partial (" + entry.coveredDays + "d)" : ""),
          number(entry.sales), number(entry.units), money(entry.revenue),
          entry.sales ? money(entry.revenue / entry.sales) : "—", rowProfit(entry)
        ]));
      if (entries.length < count) {
        const more = document.createElement("button"); more.type = "button"; more.className = "secondary time-more";
        more.textContent = "Show " + Math.min(step, count - entries.length) + " more " + (grain === "day" ? "days" : "months");
        more.onclick = () => { state[grain] += step; paint(grain); }; slot.append(more);
      }
    }
    paint("day"); paint("month");
  }
  function renderStats() {
    const oldPlatform = marketplace.value;
    const platforms = [...new Set(data.sales.map(sale => sale.marketplace || "Unspecified"))].sort();
    marketplace.innerHTML = '<option value="all">All marketplaces</option>' +
      platforms.map(name => '<option value="' + escape(name) + '">' + escape(name) + '</option>').join("");
    marketplace.value = platforms.includes(oldPlatform) ? oldPlatform : "all";
    if (!ready) {
      summary.replaceChildren();
      reports.replaceChildren();
      timeMetrics.hidden = true;
      timeMetrics.replaceChildren();
      coverage.textContent = session ? "Loading your sales…" : "Sign in to see your sales stats.";
      return;
    }
    const localToday = new Date();
    const today = localToday.getFullYear() + "-" + String(localToday.getMonth() + 1).padStart(2, "0") +
      "-" + String(localToday.getDate()).padStart(2, "0");
    const stats = buildResellerStats(data.items, data.sales, {
      today, days: period.value === "all" ? null : Number(period.value), marketplace: marketplace.value,
    }, saleProfit);
    const total = stats.totals;
    renderTimeMetrics(timeMetrics, stats);
    const unsold = data.items.filter(item => item.status !== "sold");
    const inventoryCost = unsold.reduce((sum, item) => sum + availableStockCost(item), 0);
    const expectedRevenue = unsold.reduce((sum, item) => sum + Number(item.expectedPrice || 0), 0);
    const periodStats = buildResellerStats(data.items, data.sales, {
      today, days: period.value === "all" ? null : Number(period.value), marketplace: "all",
    }, saleProfit);
    const platformTotal = name => periodStats.marketplaces.find(entry => normalizeSalePlatform(entry.name) === name) ||
      { units: 0, revenue: 0, sales: 0 };
    coverage.textContent = total.sales
      ? number(total.sales) + " recorded sales · Profit available for " + number(total.completeSales) +
        " sales · Listing dates available for " + number(total.speedUnits) + " of " + number(total.units) + " sold units."
      : "Your recorded sales will appear here for the selected period and marketplace.";
    if (total.invalidDates) coverage.textContent += " " + number(total.invalidDates) + " sale(s) have missing or future dates.";
    const cards = [
      ...["eBay", "Etsy", "Facebook Marketplace"].map(name => {
        const platform = platformTotal(name);
        return [name + " total sales", money(platform.revenue),
          number(platform.units) + " units · " + number(platform.sales) + " sale records · Selected date range, item revenue"];
      }),
      ["Units sold", number(total.units), number(total.sales) + " sale records"],
      ...(total.etsySales ? [["Etsy Offsite Ads", total.etsyAdsKnown ? money(total.etsyAds) : "Unavailable", number(total.etsyAdsKnown) + " of " + number(total.etsySales) + " Etsy sales with verified fee breakdowns; included in platform fees"]] : []),
      ["Product revenue", money(total.revenue), "Item sale prices, excluding shipping and tax"],
      ["Known net profit", total.completeSales ? money(total.profit) : "Pending costs", "After purchase cost, shipping, and recorded fees"],
      ["Average time to sell", days(total), "From listing date to sale, weighted by units"],
      ["Profit per unit", total.completeUnits ? money(total.profit / total.completeUnits) : "—", "Across sales with complete costs"],
      ["Return on cost", total.cost > 0 ? (100 * total.profit / total.cost).toFixed(1) + "%" : "—", "Known net profit ÷ allocated purchase cost"],
      ["Inventory cost", money(inventoryCost), "Current unsold inventory across all dates"],
      ["Expected sales", money(expectedRevenue), "Current unsold items at their asking price"],
    ];
    summary.innerHTML = cards.map(([label, value, note],index) => {
      const platform=["eBay","Etsy","Facebook Marketplace"][index];
      const tag=platform?"button":"article";
      return '<'+tag+(platform?' type="button" class="stats-drilldown" data-stats-sales="'+escape(platform)+'"':'')+'><span>'+escape(label)+'</span><strong>'+escape(value)+'</strong><small>'+escape(note)+'</small>'+(platform?'<small class="stats-drilldown-hint">View sales →</small>':'')+'</'+tag+'>';
    }).join("");

    const best = stats.products.sort((a, b) => b.units - a.units || b.revenue - a.revenue).slice(0, 10);
    const quickest = stats.products.filter(entry => entry.speedUnits)
      .sort((a, b) => a.speedDays / a.speedUnits - b.speedDays / b.speedUnits || b.speedUnits - a.speedUnits).slice(0, 10);
    const profitable = stats.products.filter(entry => entry.completeSales)
      .sort((a, b) => b.profit - a.profit).slice(0, 10);
    const categories = stats.categories.sort((a, b) => b.units - a.units || b.revenue - a.revenue).slice(0, 10);
    reports.innerHTML =
      table("Best sellers", "Items ranked by total units sold. Matching item titles are grouped together.",
        ["Item", "Units", "Revenue"], best.map(entry => [entry.name, number(entry.units), money(entry.revenue)])) +
      table("Quickest sellers", "Average days from listing to sale. The unit count shows how much history supports each result.",
        ["Item", "Avg. days", "Dated units"], quickest.map(entry => [entry.name, days(entry), number(entry.speedUnits)])) +
      table("Most profit", "Total net profit from sales with complete recorded costs and expenses.",
        ["Item", "Net profit", "Complete units"], profitable.map(entry => [entry.name, profit(entry), number(entry.completeUnits)])) +
      table("Categories", "Compare the types of items that sell. Add a category to an item to improve this breakdown.",
        ["Category", "Units", "Revenue", "Known profit"], categories.map(entry => [entry.name, number(entry.units), money(entry.revenue), profit(entry)])) +
      table("Marketplaces", "Based on the marketplace recorded on each sale.",
        ["Marketplace", "Units", "Revenue", "Known profit"], stats.marketplaces.sort((a, b) => b.revenue - a.revenue)
          .map(entry => [entry.name, number(entry.units), money(entry.revenue), profit(entry)]));
  }
  summary.addEventListener("click",event=>{
    const card=event.target.closest("[data-stats-sales]");
    if(card)openSalesPage(card.dataset.statsSales,period.value,"stats");
  });
  function showStatsRoute() {
    const visible = location.hash === "#stats";
    const scope=statsSalesRoute();
    const scopeKey=scope?scope.platform+"|"+scope.days:null;
    const changed=scopeKey!==lastSalesScope;
    page.classList.toggle("hidden", !visible);
    home.classList.toggle("hidden", visible || !!scope);
    salesPage.classList.toggle("hidden", !scope);
    document.getElementById("statsLink").setAttribute("aria-current", visible || scope?.from==="stats" ? "page" : "false");
    if(scope){
      if(salesPanel.parentElement!==salesPage)salesPage.append(salesPanel);
      if(changed)document.getElementById("salesSearchInput").value="";
      salesPage.querySelector("#marketplaceSalesTitle").textContent=scope.platform+" sales";
      salesPage.querySelector("#marketplaceSalesBack").href=scope.from==="stats"?"#stats":"#";
      salesPage.querySelector("#marketplaceSalesBack").textContent=scope.from==="stats"?"← Back to stats":"← Back to home";
      drillPeriod.value=scope.days===null?"all":String(scope.days);
      renderSalesHeader(scope);renderSales();
      if(changed){salesPage.querySelector("#marketplaceSalesTitle").focus({preventScroll:true});window.scrollTo(0,0);}
    }else{
      if(salesPanel.parentElement===salesPage){salesHomeMarker.after(salesPanel);document.getElementById("salesSearchInput").value="";renderSales();}
      if (visible) {
        renderStats();
        document.getElementById("statsTitle").focus({ preventScroll: true });
        window.scrollTo(0, 0);
      }
    }
    lastSalesScope=scopeKey;
  }
  const renderApp = render;
  render = function () {
    renderApp();
    if (location.hash === "#stats") renderStats();
    const scope=statsSalesRoute();if(scope)renderSalesHeader(scope);
    renderMarketplacePopup();
  };
  period.addEventListener("change", renderStats);
  marketplace.addEventListener("change", renderStats);
  window.addEventListener("hashchange", showStatsRoute);
  showStatsRoute();
})();
