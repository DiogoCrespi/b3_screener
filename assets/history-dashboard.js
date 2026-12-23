(() => {
  'use strict';

  // Market settings. history-dashboard.html uses the B3 defaults; other markets set
  // window.HISTORY_MARKET before loading this script (see history-dashboard-us.html).
  const market = {
    id: 'B3',
    dataVar: 'B3_HISTORY_DATA',
    buildCommand: 'npm run build:history',
    screenerUrl: './index.html',
    title: 'B3 SCREENER',
    currency: 'R$',
    localStart: '2026-03-13',
    defaultTicker: 'PETR4',
    fundLabel: 'Fundo',
    fundShort: 'FII',
    fundPlural: 'fundos',
    rateLabel: 'Selic',
    cashLabel: 'Selic estimada',
    yahooSuffix: '.SA',
    newsLocale: 'hl=pt-BR&gl=BR&ceid=BR:pt',
    newsQuery: ticker => (/\d{2}$/.test(ticker) ? `${ticker} FII` : `${ticker} ação B3`),
    dividendTax: 0.15,
    tradingCost: 0.0003 + 0.0010,
    benchmarks: { stock: { label: 'Ibovespa', tickers: ['^BVSP'] }, fund: { label: 'IFIX', tickers: ['IFIX'] } },
    metricCatalog: null,
    ...(window.HISTORY_MARKET || {})
  };
  const CUR = market.currency;

  const data = window[market.dataVar];
  if (!data) {
    document.body.innerHTML = `<main class="page-shell"><h1>Histórico indisponível</h1><p>Execute <code>${market.buildCommand}</code> para gerar o artefato histórico.</p><a href="${market.screenerUrl}">Voltar ao screener</a></main>`;
    return;
  }

  const $ = selector => document.querySelector(selector);
  const metricCatalog = market.metricCatalog || {
    stock: {
      price: ['Preço', CUR, 2], dy: ['Dividend Yield', '%', 2], score: ['Score', '', 2],
      pvp: ['P/VP', 'x', 2], roe: ['ROE', '%', 2], roic: ['ROIC', '%', 2],
      liquidity: ['Liquidez', CUR, 0], graham: ['Preço Graham', CUR, 2], bazin: ['Preço Bazin', CUR, 2],
      payout: ['Payout', '%', 2], growth: ['Crescimento 5a', '%', 2]
    },
    fund: {
      price: ['Preço', CUR, 2], dy: ['Dividend Yield', '%', 2], score: ['Score', '', 2],
      pvp: ['P/VP', 'x', 2], liquidity: ['Liquidez', CUR, 0], marketCap: ['Valor de mercado', CUR, 0],
      vacancy: ['Vacância', '%', 2], ffoYield: ['FFO Yield', '%', 2], capRate: ['Cap Rate', '%', 2]
    }
  };
  // B3 funds (FIIs) report vacancy and cap rate; US REITs/ETFs do not.
  const hasVacancyData = Boolean(metricCatalog.fund.vacancy);
  
  const state = { type: 'stock', ticker: '', compare: '', metric: 'price', period: 'all', mode: 'local' };
  const tooltip = $('#chartTooltip');
  let toastTimer;
  let activeNewsAbortController = null;

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
  }

  const labelMap = {
    'STAR_GROWTH': 'Estrela (Crescimento)',
    'STAR_INCOME': 'Estrela (Dividendos)',
    'STAR_VALUE': 'Estrela (Valor)',
    'STAR': 'Estrela',
    'OPPORTUNITY': 'Oportunidade',
    'UNDER_REVIEW': 'Sob Revisão',
    'NEUTRAL': 'Neutro',
    'TOP_PICK': 'Top Pick',
    'REAL_ESTATE_PHYSICAL': 'Tijolo (Físico)',
    'REAL_ESTATE_CREDIT': 'Papel (Recebíveis)',
    'AGRO_CREDIT': 'Fiagro (Crédito)',
    'AGRO_LAND': 'Fiagro (Terra)',
    'INFRA_CREDIT': 'FI-Infra',
    'FUND_OF_FUNDS': 'Fundo de Fundos (FoF)',
    'HYBRID': 'Híbrido',
    'UNKNOWN': 'Não Classificado'
  };

  function translateLabel(val) {
    return labelMap[val] || val;
  }

  function fieldIndex(type, field) { return data.fields[type].indexOf(field); }
  function formatDate(date) { return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`)); }
  function compact(value) { return new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 }).format(value); }
  function formatValue(type, metric, value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return 'N/D';
    const [, suffix, digits] = metricCatalog[type][metric] || [metric, '', 2];
    if ((metric === 'liquidity' || metric === 'marketCap') && Math.abs(value) >= 1000) return `${suffix} ${compact(value)}`.trim();
    const number = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
    return suffix === CUR ? `${CUR} ${number}` : suffix === 'x' ? `${number}x` : `${number}${suffix}`;
  }
  // The USD/BRL rate is always quoted in reais, whatever the market's currency.
  function formatBrlRate(value) {
    return validNumber(value) ? `R$ ${new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}` : 'N/D';
  }
  function validNumber(value) { return typeof value === 'number' && Number.isFinite(value); }
  function percentChange(first, last) { return validNumber(first) && validNumber(last) && first !== 0 ? ((last / first) - 1) * 100 : null; }
  function signed(value, suffix = '%') { return validNumber(value) ? `${value > 0 ? '+' : ''}${value.toFixed(2)}${suffix}` : 'N/D'; }
  function average(values) {
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  }
  function formatSummary(value, digits = 2, suffix = '') {
    return validNumber(value) ? `${value.toFixed(digits)}${suffix}` : 'N/D';
  }

  function downsample(points, maxPoints = 150) {
    if (points.length <= maxPoints) return points;
    const bucketSize = Math.ceil(points.length / maxPoints);
    const result = [];
    for (let i = 0; i < points.length; i += bucketSize) {
      const bucket = points.slice(i, i + bucketSize);
      const avgPoint = { ...bucket[0] };
      const numericFields = [...new Set([...Object.keys(metricCatalog.stock), ...Object.keys(metricCatalog.fund)])];
      numericFields.forEach(field => {
        const vals = bucket.map(b => b[field]).filter(validNumber);
        if (vals.length > 0) {
          avgPoint[field] = vals.reduce((a, b) => a + b, 0) / vals.length;
        } else {
          avgPoint[field] = null;
        }
      });
      const mid = bucket[Math.floor(bucket.length / 2)];
      avgPoint.date = mid.date;
      avgPoint.dateIndex = mid.dateIndex;
      result.push(avgPoint);
    }
    return result;
  }

  function decodeSeries(type, ticker) {
    const source = data.series[type][ticker];
    if (!source) return [];
    const points = source.d.map((dateIndex, index) => {
      const point = { dateIndex, date: data.dates[dateIndex] };
      data.fields[type].forEach((field, fieldPosition) => { point[field] = source.v[index][fieldPosition]; });
      return point;
    });
    if (state.mode === 'local') {
      // Local history starts with the market's first daily snapshot.
      return points.filter(p => p.date >= market.localStart);
    }
    return points;
  }

  function filterPeriod(points, period = state.period) {
    if (period === 'all' || !points.length) return points;
    const last = new Date(`${points.at(-1).date}T12:00:00Z`);
    const threshold = new Date(last);
    threshold.setUTCDate(threshold.getUTCDate() - Number(period));
    return points.filter(point => new Date(`${point.date}T12:00:00Z`) >= threshold);
  }

  function metricValues(points, metric) { return points.map(point => point[metric]).filter(validNumber); }
  function firstLastValid(points, metric) {
    const valid = points.filter(point => validNumber(point[metric]));
    return valid.length ? [valid[0], valid.at(-1)] : [null, null];
  }

  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2400);
  }

  function readQuery() {
    const params = new URLSearchParams(location.search);
    const type = params.get('type');
    if (type === 'stock' || type === 'fund') state.type = type;
    const mode = params.get('mode');
    if (mode === 'local' || mode === 'extended') state.mode = mode;
    const tickers = Object.keys(data.series[state.type]);
    const requested = params.get('ticker');
    state.ticker = tickers.includes(requested) ? requested : (state.type === 'stock' && tickers.includes(market.defaultTicker) ? market.defaultTicker : tickers.sort((a, b) => data.series[state.type][b].d.length - data.series[state.type][a].d.length)[0]);
    const metric = params.get('metric');
    if (metricCatalog[state.type][metric]) state.metric = metric;
    const period = params.get('period');
    if (['30', '90', '365', 'all'].includes(period)) state.period = period;
    const compare = params.get('compare');
    if (tickers.includes(compare) && compare !== state.ticker) state.compare = compare;
  }

  function writeQuery() {
    const params = new URLSearchParams({ type: state.type, ticker: state.ticker, metric: state.metric, period: state.period, mode: state.mode });
    if (state.compare) params.set('compare', state.compare);
    history.replaceState(null, '', `${location.pathname}?${params}${location.hash}`);
  }

  function renderSummary() {
    const meta = data.meta;
    const accepted = meta.accepted.stock + meta.accepted.fund;
    $('#summaryGrid').innerHTML = [
      ['Período', `${formatDate(meta.range.from)} → ${formatDate(meta.range.to)}`, `${data.dates.length} datas canônicas`],
      ['Ativos', `${meta.assets.stock + meta.assets.fund}`, `${meta.assets.stock} ações · ${meta.assets.fund} ${market.fundPlural}`],
      ['Snapshots válidos', `${accepted}`, `${meta.accepted.stock} ações · ${meta.accepted.fund} ${market.fundPlural}`],
      ['Qualidade', `${meta.rejected.length} rejeitados`, `${((accepted / meta.sourceFiles) * 100).toFixed(1)}% de aproveitamento`]
    ].map(([label, value, detail]) => `<article class="stat-card"><span class="stat-label">${label}</span><strong class="stat-value" ${label === 'Período' ? 'style="color: var(--accent);"' : ''}>${value}</strong><span class="stat-detail">${detail}</span></article>`).join('');
    $('#freshness').innerHTML = `<strong>Atualizado até ${formatDate(meta.range.to)}</strong><br>Artefato v${meta.version}, gerado a partir de ${meta.sourceFiles} snapshots.`;
  }

  function populateControls() {
    document.querySelectorAll('#assetType button').forEach(button => button.classList.toggle('active', button.dataset.type === state.type));
    document.querySelectorAll('#historyModeToggle button').forEach(button => button.classList.toggle('active', button.dataset.mode === state.mode));
    
    // Update period select options based on history mode
    const select = $('#periodSelect');
    const currentValue = select.value || state.period;
    if (state.mode === 'local') {
      select.innerHTML = `
        <option value="30">30 dias</option>
        <option value="90">90 dias</option>
        <option value="all">Todo o histórico local</option>
      `;
      if (currentValue === '365') {
        state.period = 'all';
      }
    } else {
      select.innerHTML = `
        <option value="30">30 dias</option>
        <option value="90">90 dias</option>
        <option value="365">1 Ano</option>
        <option value="all">Todo o histórico</option>
      `;
    }

    const tickers = Object.keys(data.series[state.type]).sort();
    const globalAssets = [
      ...Object.keys(data.series.stock).map(ticker => ({ ticker, type: 'stock', label: 'Ação' })),
      ...Object.keys(data.series.fund).map(ticker => ({ ticker, type: 'fund', label: market.fundLabel }))
    ].sort((a, b) => a.ticker.localeCompare(b.ticker));
    $('#assetOptions').innerHTML = globalAssets.map(asset => `<option value="${escapeHTML(asset.ticker)}" label="${asset.label}"></option>`).join('');
    $('#assetSearch').value = state.ticker;
    $('#assetSearch').placeholder = `Buscar entre ${globalAssets.length} ações e ${market.fundPlural}`;
    $('#compareAsset').innerHTML = `<option value="">Sem comparação</option>${tickers.filter(ticker => ticker !== state.ticker).map(ticker => `<option value="${escapeHTML(ticker)}" ${ticker === state.compare ? 'selected' : ''}>${escapeHTML(ticker)}</option>`).join('')}`;
    const metrics = metricCatalog[state.type];
    if (!metrics[state.metric]) state.metric = 'price';
    $('#metricSelect').innerHTML = Object.entries(metrics).map(([key, [label]]) => `<option value="${key}" ${key === state.metric ? 'selected' : ''}>${label}</option>`).join('');
    
    select.value = state.period;
  }

  function renderAsset() {
    const allPoints = decodeSeries(state.type, state.ticker);
    const points = filterPeriod(allPoints);
    const latest = allPoints.at(-1) || {};
    const [firstMetric, lastMetric] = firstLastValid(points, state.metric);
    const values = metricValues(points, state.metric);
    const variation = percentChange(firstMetric?.[state.metric], lastMetric?.[state.metric]);
    $('#assetKind').textContent = state.type === 'stock' ? 'Ação listada' : (translateLabel(latest.fundType) || 'Fundo listado');
    $('#assetTitle').textContent = state.ticker;
    $('#assetRange').textContent = points.length ? `${formatDate(points[0].date)} a ${formatDate(points.at(-1).date)} · ${points.length} observações` : 'Sem observações no período';
    $('#assetSignal').textContent = translateLabel(latest.signal || 'SEM SINAL');
    $('#assetCategory').textContent = [translateLabel(latest.category), translateLabel(latest.exposure)].filter(Boolean).join(' · ') || 'Sem categoria';
    $('#selectionQuality').innerHTML = `<strong>${allPoints.length} pontos disponíveis</strong><br>${points.length} no período atual. ${allPoints.length < data.dates.length ? `${data.dates.length - allPoints.length} datas sem observação para o ativo.` : 'Série completa no calendário aceito.'}`;

    const latestPrice = [...allPoints].reverse().find(point => validNumber(point.price))?.price;
    const latestDy = [...allPoints].reverse().find(point => validNumber(point.dy))?.dy;
    const latestScore = [...allPoints].reverse().find(point => validNumber(point.score))?.score;
    const latestPvp = [...allPoints].reverse().find(point => validNumber(point.pvp))?.pvp;
    const kpis = [
      ['Último preço', formatValue(state.type, 'price', latestPrice), latest.date ? formatDate(latest.date) : '—', ''],
      ['DY atual', formatValue(state.type, 'dy', latestDy), 'trailing do snapshot', ''],
      ['Score atual', formatValue(state.type, 'score', latestScore), latest.signal || 'sem sinal', ''],
      ['P/VP atual', formatValue(state.type, 'pvp', latestPvp), 'valor patrimonial', ''],
      [`Variação · ${metricCatalog[state.type][state.metric][0]}`, signed(variation), `${formatValue(state.type, state.metric, firstMetric?.[state.metric])} → ${formatValue(state.type, state.metric, lastMetric?.[state.metric])}`, variation > 0 ? 'positive' : variation < 0 ? 'negative' : '']
    ];
    $('#kpiGrid').innerHTML = kpis.map(([label, value, detail, css]) => `<article class="kpi"><span class="kpi-label">${escapeHTML(label)}</span><strong class="kpi-value ${css}">${escapeHTML(value)}</strong><span class="kpi-detail">${escapeHTML(detail)}</span></article>`).join('');
    
    renderNews(state.ticker);
    renderBuyMoment(allPoints, points);
    renderInsights(points);
    renderMainChart(points);
    renderMiniCharts(points);
    renderTimeline(allPoints);
    renderMacro();
  }

  function getBuyMomentData(ticker, type) {
    const allPoints = decodeSeries(type, ticker);
    if (!allPoints.length) return null;

    const latest = allPoints.at(-1) || {};
    const currentPrice = [...allPoints].reverse().find(p => validNumber(p.price))?.price;
    const currentScore = [...allPoints].reverse().find(p => validNumber(p.score))?.score;
    const currentDy = [...allPoints].reverse().find(p => validNumber(p.dy))?.dy;
    const currentPvp = [...allPoints].reverse().find(p => validNumber(p.pvp) && p.pvp !== 0)?.pvp;
    const currentSignal = latest.signal || '';

    if (!validNumber(currentPrice)) return null;

    // 1. Preço histórico
    const prices = allPoints.map(p => p.price).filter(validNumber);
    const minPrice = Math.min(...prices);
    const maxPrice = Math.max(...prices);
    const priceRange = maxPrice - minPrice;
    const pricePercentile = priceRange > 0 ? ((currentPrice - minPrice) / priceRange) * 100 : 50;

    // 2. Dividend Yield histórico
    const dys = allPoints.map(p => p.dy).filter(validNumber);
    const avgDy = average(dys);

    // 3. P/VP histórico
    const pvps = allPoints.map(p => p.pvp).filter(value => validNumber(value) && value > 0);
    const avgPvp = average(pvps);

    // 4. Margem de segurança (Ações)
    const latestGraham = [...allPoints].reverse().find(p => validNumber(p.graham))?.graham;
    const latestBazin = [...allPoints].reverse().find(p => validNumber(p.bazin))?.bazin;

    // Lógica do Scoring (Atratividade)
    let score = 50;

    // Qualidade
    if (validNumber(currentScore)) {
      if (currentScore >= 7.5) score += 15;
      else if (currentScore >= 6.0) score += 5;
      else if (currentScore < 5.0) score -= 15;
      if (currentScore < 4.0) score -= 20;
    }

    // Posição do preço
    score += (50 - pricePercentile) * 0.6; // Max +30 se min histórico, -30 se max histórico

    // Valuation por classe de ativo
    const reasons = [];
    if (type === 'stock') {
      let positiveMargins = 0;
      let totalMargins = 0;

      if (validNumber(latestGraham) && latestGraham > 0) {
        totalMargins++;
        const margin = ((latestGraham - currentPrice) / latestGraham) * 100;
        if (margin > 0) {
          positiveMargins++;
          reasons.push(`Preço está <strong>${margin.toFixed(1)}% abaixo</strong> do preço de Graham (${formatValue(type, 'price', latestGraham)}).`);
        } else {
          reasons.push(`Preço está acima do preço de Graham (${formatValue(type, 'price', latestGraham)}).`);
        }
      }

      if (validNumber(latestBazin) && latestBazin > 0) {
        totalMargins++;
        const margin = ((latestBazin - currentPrice) / latestBazin) * 100;
        if (margin > 0) {
          positiveMargins++;
          reasons.push(`Margem de segurança de <strong>${margin.toFixed(1)}%</strong> sobre o Preço Bazin (${formatValue(type, 'price', latestBazin)}).`);
        } else {
          reasons.push(`Preço acima do Preço Teto de Bazin (${formatValue(type, 'price', latestBazin)}).`);
        }
      }

      if (totalMargins > 0) {
        if (positiveMargins === totalMargins) score += 15;
        else if (positiveMargins > 0) score += 5;
        else score -= 15;
      }
    } else {
      // FIIs
      if (validNumber(currentPvp) && currentPvp > 0) {
        if (currentPvp < 1.0) {
          score += 10;
          reasons.push(`P/VP atual de <strong>${currentPvp.toFixed(2)}x</strong> indica desconto patrimonial (abaixo de 1.0x).`);
        } else if (currentPvp > 1.08) {
          score -= 15;
          reasons.push(`Fundo negociado com ágio patrimonial relevante (P/VP de <strong>${currentPvp.toFixed(2)}x</strong>).`);
        }
        if (avgPvp !== null && avgPvp - currentPvp > 0.05) {
          score += 5;
          reasons.push(`Múltiplo P/VP descontado em relação à média histórica (Média: <strong>${avgPvp.toFixed(2)}x</strong>).`);
        }
      }
    }

    // Dividends
    if (validNumber(currentDy) && avgDy > 0) {
      if (currentDy > avgDy * 1.05 && currentDy >= 6.0) {
        score += 10;
        reasons.push(`Dividend Yield atual de <strong>${currentDy.toFixed(2)}%</strong> está acima da média histórica (<strong>${avgDy.toFixed(2)}%</strong>).`);
      } else if (currentDy < avgDy * 0.8) {
        score -= 10;
        reasons.push(`Yield de <strong>${currentDy.toFixed(2)}%</strong> está abaixo da sua média histórica (<strong>${avgDy.toFixed(2)}%</strong>).`);
      }
    }

    // Sinais / Tese
    if (currentSignal.includes('COMPRA') || currentSignal.includes('STAR')) {
      score += 10;
    } else if (currentSignal.includes('REVISAR') || currentSignal.includes('VEND')) {
      score -= 15;
    }

    score = Math.max(0, Math.min(100, score));

    // Determina o status
    let statusClass = 'neutro';
    let statusLabel = 'Zona Neutra';
    
    if (validNumber(currentScore) && currentScore < 4.0) {
      statusClass = 'evitar';
      statusLabel = 'Alto Risco';
      reasons.unshift('<strong>Alerta de Qualidade:</strong> Score de fundamentos baixo (abaixo de 4.0), indicando possível armadilha.');
    } else if (score >= 65) {
      statusClass = 'oportunidade';
      statusLabel = 'Melhor Momento';
    } else if (score <= 35 || pricePercentile > 80) {
      statusClass = 'passou';
      statusLabel = 'Momento Passou';
    }

    // Razão de preço geral
    if (pricePercentile < 25) {
      reasons.unshift(`Preço atual (${formatValue(type, 'price', currentPrice)}) está muito próximo da mínima histórica registrada de ${formatValue(type, 'price', minPrice)} (percentil ${pricePercentile.toFixed(0)}%).`);
    } else if (pricePercentile > 75) {
      reasons.unshift(`Preço atual está próximo da máxima histórica de ${formatValue(type, 'price', maxPrice)} (percentil ${pricePercentile.toFixed(0)}%).`);
    } else {
      reasons.push(`Preço atual de ${formatValue(type, 'price', currentPrice)} está na faixa intermediária histórica (entre ${formatValue(type, 'price', minPrice)} e ${formatValue(type, 'price', maxPrice)}).`);
    }

    return { ticker, score, statusClass, statusLabel, reasons, currentPrice, currentScore, currentPvp, currentDy };
  }

  function renderBuyMoment(allPoints, points) {
    const card = $('#buyMomentCard');
    const primaryData = getBuyMomentData(state.ticker, state.type);
    if (!primaryData) {
      card.style.display = 'none';
      return;
    }

    const hasCompare = state.compare && data.series[state.type][state.compare];
    const compareData = hasCompare ? getBuyMomentData(state.compare, state.type) : null;

    if (!hasCompare) {
      card.innerHTML = `
        <div class="buy-moment-header">
          <h3 class="buy-moment-title">🛍️ Momento de Compra</h3>
          <span class="buy-moment-status ${primaryData.statusClass}">${primaryData.statusLabel}</span>
        </div>
        <div class="buy-moment-content">
          <div class="buy-moment-metric-box">
            <div class="buy-moment-bar-label">
              <span>Atratividade</span>
              <span class="buy-moment-bar-value">${primaryData.score.toFixed(0)}/100</span>
            </div>
            <div class="buy-moment-bar-wrap" role="progressbar" aria-valuenow="${primaryData.score.toFixed(0)}" aria-valuemin="0" aria-valuemax="100" aria-label="Pontuação de Atratividade de Preço">
              <div class="buy-moment-bar-fill ${primaryData.statusClass}" style="width: ${primaryData.score.toFixed(0)}%;"></div>
            </div>
          </div>
          <ul class="buy-moment-reasons">
            ${primaryData.reasons.map(r => `<li>${r}</li>`).join('')}
          </ul>
        </div>
      `;
    } else {
      let verdictText = '';
      let verdictClass = 'equal';
      if (primaryData.score > compareData.score + 5) {
        verdictText = `🏆 <strong>${primaryData.ticker}</strong> é a melhor opção de compra no momento com score de atratividade de <strong>${primaryData.score.toFixed(0)}/100</strong> (contra ${compareData.score.toFixed(0)}/100 de ${compareData.ticker}).`;
        verdictClass = 'primary-best';
      } else if (compareData.score > primaryData.score + 5) {
        verdictText = `🏆 <strong>${compareData.ticker}</strong> é a melhor opção de compra no momento com score de atratividade de <strong>${compareData.score.toFixed(0)}/100</strong> (contra ${primaryData.score.toFixed(0)}/100 de ${primaryData.ticker}).`;
        verdictClass = 'compare-best';
      } else {
        verdictText = `⚖️ Ambos os ativos possuem atratividade semelhante no momento (<strong>${primaryData.score.toFixed(0)}/100</strong> vs <strong>${compareData.score.toFixed(0)}/100</strong>).`;
        verdictClass = 'equal';
      }

      card.innerHTML = `
        <div class="buy-moment-header">
          <h3 class="buy-moment-title">🛍️ Comparativo: Momento de Compra</h3>
        </div>
        <div class="buy-moment-comparison-verdict ${verdictClass}">
          ${verdictText}
        </div>
        <div class="buy-moment-columns">
          <div class="buy-moment-column">
            <div class="buy-moment-header" style="margin-bottom: 8px;">
              <strong style="font-size: 1.05rem;">${primaryData.ticker}</strong>
              <span class="buy-moment-status ${primaryData.statusClass}">${primaryData.statusLabel}</span>
            </div>
            <div class="buy-moment-metric-box" style="margin-bottom: 12px;">
              <div class="buy-moment-bar-label">
                <span>Atratividade</span>
                <span class="buy-moment-bar-value">${primaryData.score.toFixed(0)}/100</span>
              </div>
              <div class="buy-moment-bar-wrap" role="progressbar" aria-valuenow="${primaryData.score.toFixed(0)}" aria-valuemin="0" aria-valuemax="100">
                <div class="buy-moment-bar-fill ${primaryData.statusClass}" style="width: ${primaryData.score.toFixed(0)}%;"></div>
              </div>
            </div>
            <ul class="buy-moment-reasons" style="padding-left: 15px; font-size: 0.8rem;">
              ${primaryData.reasons.map(r => `<li>${r}</li>`).join('')}
            </ul>
          </div>
          <div class="buy-moment-column">
            <div class="buy-moment-header" style="margin-bottom: 8px;">
              <strong style="font-size: 1.05rem;">${compareData.ticker}</strong>
              <span class="buy-moment-status ${compareData.statusClass}">${compareData.statusLabel}</span>
            </div>
            <div class="buy-moment-metric-box" style="margin-bottom: 12px;">
              <div class="buy-moment-bar-label">
                <span>Atratividade</span>
                <span class="buy-moment-bar-value">${compareData.score.toFixed(0)}/100</span>
              </div>
              <div class="buy-moment-bar-wrap" role="progressbar" aria-valuenow="${compareData.score.toFixed(0)}" aria-valuemin="0" aria-valuemax="100">
                <div class="buy-moment-bar-fill ${compareData.statusClass}" style="width: ${compareData.score.toFixed(0)}%;"></div>
              </div>
            </div>
            <ul class="buy-moment-reasons" style="padding-left: 15px; font-size: 0.8rem;">
              ${compareData.reasons.map(r => `<li>${r}</li>`).join('')}
            </ul>
          </div>
        </div>
      `;
    }
    card.style.display = 'flex';
  }

  async function renderNews(ticker) {
    const newsSection = $('#newsSection');
    const newsTrack = $('#newsTrack');
    
    if (activeNewsAbortController) {
      activeNewsAbortController.abort();
    }
    activeNewsAbortController = new AbortController();
    const { signal } = activeNewsAbortController;

    newsSection.style.display = 'flex';
    newsTrack.innerHTML = Array.from({ length: 4 }).map(() => '<div class="news-skeleton"></div>').join('');

    try {
      let newsItems = [];

      // 1. Tenta obter notícias específicas do Yahoo Finance via rss2json
      try {
        const yahooTicker = ticker.includes('.') ? ticker : `${ticker}${market.yahooSuffix}`;
        const yahooUrl = `https://finance.yahoo.com/rss/headline?s=${yahooTicker}`;
        const rss2jsonUrl = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(yahooUrl)}`;
        
        const fetchController = new AbortController();
        const abortHandler = () => fetchController.abort();
        signal.addEventListener('abort', abortHandler);
        
        const timeoutId = setTimeout(() => {
          fetchController.abort();
        }, 5000); // 5s timeout
        
        const response = await fetch(rss2jsonUrl, { signal: fetchController.signal });
        clearTimeout(timeoutId);
        signal.removeEventListener('abort', abortHandler);
        
        if (response.ok) {
          const json = await response.json();
          if (json.status === 'ok' && json.items && json.items.length > 0) {
            newsItems = json.items.map(item => {
              let source = 'Yahoo Finance';
              if (item.link) {
                try {
                  const host = new URL(item.link).hostname;
                  if (host.includes('bloomberg')) source = 'Bloomberg';
                  else if (host.includes('reuters')) source = 'Reuters';
                  else if (host.includes('infomoney')) source = 'InfoMoney';
                  else if (host.includes('valor')) source = 'Valor Econômico';
                  else if (host.includes('estadao')) source = 'Estadão';
                  else if (host.includes('globo') || host.includes('g1')) source = 'O Globo';
                  else if (host.includes('moneytimes')) source = 'Money Times';
                  else if (host.includes('forbes')) source = 'Forbes';
                  else if (host.includes('exame')) source = 'Exame';
                } catch (e) {}
              }
              return {
                title: item.title || '',
                link: item.link || '#',
                pubDate: item.pubDate || '',
                source: source
              };
            });
          }
        }
      } catch (yahooErr) {
        if (signal.aborted) throw yahooErr;
        console.warn('Yahoo Finance RSS fetch failed or empty, falling back to Google News RSS...', yahooErr);
      }

      // 2. Se falhar ou estiver vazio, faz fallback para o Google News RSS via rss2json
      // (proxies CORS diretos estão bloqueados — rss2json funciona e tem CORS)
      if (newsItems.length === 0) {
        // Query inteligente: FIIs (sufixo 11) vs ações
        const baseQ = market.newsQuery(ticker);
        const fallbackQ = ticker; // query mais ampla se a primeira falhar

        const buildGoogleUrl = (q) =>
          `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&${market.newsLocale}`;

        const tryGoogleFetch = async (googleRssUrl) => {
          const rss2jsonUrl = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(googleRssUrl)}`;
          const fetchController = new AbortController();
          const abortHandler = () => fetchController.abort();
          signal.addEventListener('abort', abortHandler);
          const timeoutId = setTimeout(() => fetchController.abort(), 10000);
          try {
            const response = await fetch(rss2jsonUrl, { signal: fetchController.signal });
            clearTimeout(timeoutId);
            signal.removeEventListener('abort', abortHandler);
            if (signal.aborted) return [];
            if (!response.ok) return [];
            const json = await response.json();
            if (json.status === 'ok' && json.items && json.items.length > 0) {
              return json.items.map(item => {
                let source = 'Google News';
                if (item.link) {
                  try {
                    const host = new URL(item.link).hostname;
                    if (host.includes('infomoney')) source = 'InfoMoney';
                    else if (host.includes('valor')) source = 'Valor Econômico';
                    else if (host.includes('estadao')) source = 'Estadão';
                    else if (host.includes('globo') || host.includes('g1')) source = 'O Globo';
                    else if (host.includes('moneytimes')) source = 'Money Times';
                    else if (host.includes('bloomberg')) source = 'Bloomberg';
                    else if (host.includes('reuters')) source = 'Reuters';
                    else if (host.includes('exame')) source = 'Exame';
                    else if (host.includes('forbes')) source = 'Forbes';
                    else if (host.includes('suno')) source = 'Suno';
                    else if (host.includes('funds')) source = 'Funds Explorer';
                  } catch (e) {}
                }
                return {
                  title: item.title || '',
                  link: item.link || '#',
                  pubDate: item.pubDate || '',
                  source: source
                };
              });
            }
            return [];
          } catch (err) {
            clearTimeout(timeoutId);
            signal.removeEventListener('abort', abortHandler);
            if (signal.aborted) throw err;
            return [];
          }
        };

        try {
          // Tentativa 1: query específica (ticker FII ou ticker ação B3)
          newsItems = await tryGoogleFetch(buildGoogleUrl(baseQ));

          // Tentativa 2: só o ticker (mais ampla) se a primeira falhar
          if (newsItems.length === 0 && !signal.aborted) {
            newsItems = await tryGoogleFetch(buildGoogleUrl(fallbackQ));
          }
        } catch (googleErr) {
          if (signal.aborted) throw googleErr;
          console.warn('Google News via rss2json falhou:', googleErr);
        }
      }

      if (signal.aborted) return;

      if (newsItems.length === 0) {
        newsSection.style.display = 'none';
        return;
      }

      const cardsHTML = newsItems.slice(0, 10).map(item => {
        const title = item.title;
        const link = item.link;
        const pubDateStr = item.pubDate;
        const source = item.source;

        let dateText = '—';
        if (pubDateStr) {
          try {
            dateText = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(pubDateStr));
          } catch (e) {
            dateText = pubDateStr;
          }
        }

        const lowerTitle = title.toLowerCase();
        let tagClass = 'mercado';
        let tagLabel = 'Mercado';

        if (lowerTitle.includes('fato relevante') || lowerTitle.includes('fatos relevantes') || lowerTitle.includes('comunicado ao mercado')) {
          tagClass = 'fato-relevante';
          tagLabel = 'Fato Relevante';
        } else if (lowerTitle.includes('dividendo') || lowerTitle.includes('provento') || lowerTitle.includes('jcp') || lowerTitle.includes('rendimento') || lowerTitle.includes('paga')) {
          tagClass = 'proventos';
          tagLabel = 'Proventos';
        }

        const sourceSuffix = ` - ${source}`;
        let cleanTitle = title;
        if (title.endsWith(sourceSuffix)) {
          cleanTitle = title.substring(0, title.length - sourceSuffix.length);
        }

        return `
          <a class="news-card" href="${escapeHTML(link)}" target="_blank" rel="noopener noreferrer">
            <div class="news-card-body">
              <span class="news-tag ${tagClass}">${escapeHTML(tagLabel)}</span>
              <h4 class="news-title">${escapeHTML(cleanTitle)}</h4>
            </div>
            <div class="news-meta">
              <span class="news-source">${escapeHTML(source)}</span>
              <span>${escapeHTML(dateText)}</span>
            </div>
          </a>
        `;
      }).join('');

      newsTrack.innerHTML = cardsHTML;
    } catch (error) {
      if (error.name === 'AbortError') return;
      console.warn('Error fetching news:', error);
      newsSection.style.display = 'none';
    }
  }

  function chartGeometry(seriesList, metric, compare, maxPoints = 150) {
    let commonStart = null;
    if (compare && metric === 'price') {
      const comparisonDates = new Set(seriesList[1].points.filter(point => point.price > 0).map(point => point.dateIndex));
      commonStart = seriesList[0].points.find(point => point.price > 0 && comparisonDates.has(point.dateIndex))?.dateIndex ?? null;
    }
    const normalize = commonStart !== null;
    const prepared = seriesList.map(series => {
      let points = series.points;
      let basePrice = null;
      if (normalize) {
        points = points.filter(point => point.dateIndex >= commonStart);
        basePrice = points[0].price;
        points = [points[0], ...downsample(points.slice(1), maxPoints - 1)];
      } else {
        points = downsample(points, maxPoints);
      }
      const values = points.map(point => ({
        ...point,
        chartValue: normalize ? percentChange(basePrice, point.price) : point[metric]
      }));
      return { ...series, values };
    });
    const allDateIndexes = prepared.flatMap(series => series.values.map(point => point.dateIndex));
    const dateMin = Math.min(...allDateIndexes), dateMax = Math.max(...allDateIndexes);
    const values = prepared.flatMap(series => series.values.map(point => point.chartValue)).filter(validNumber);
    if (!values.length) return null;
    let min = Math.min(...values), max = Math.max(...values);
    if (min === max) { min -= 1; max += 1; }
    const padding = (max - min) * .12;
    min -= padding; max += padding;
    return { prepared, dateMin, dateMax: Math.max(dateMax, dateMin + 1), min, max, normalize };
  }

  function renderMainChart(primaryPoints) {
    const comparisonPoints = state.compare ? filterPeriod(decodeSeries(state.type, state.compare)) : [];
    const hasCompare = Boolean(state.compare);
    const showValuation = state.type === 'stock' && state.metric === 'price' && !state.compare;
    const seriesList = [
      { ticker: state.ticker, points: primaryPoints, secondary: false }
    ];
    if (hasCompare) {
      seriesList.push({ ticker: state.compare, points: comparisonPoints, secondary: true });
    } else if (showValuation) {
      const grahamPoints = primaryPoints.map(p => ({ ...p, price: p.graham > 0 ? p.graham : null }));
      const bazinPoints = primaryPoints.map(p => ({ ...p, price: p.bazin > 0 ? p.bazin : null }));
      seriesList.push({ ticker: 'Graham', points: grahamPoints, isValuation: true, valuationType: 'graham' });
      seriesList.push({ ticker: 'Bazin', points: bazinPoints, isValuation: true, valuationType: 'bazin' });
    }

    const geometry = chartGeometry(seriesList, state.metric, hasCompare);
    const metricLabel = metricCatalog[state.type][state.metric][0];
    $('#chartTitle').textContent = geometry?.normalize ? `${metricLabel} · variação normalizada` : metricLabel;
    $('#chartEyebrow').textContent = state.period === 'all' ? 'Todo o histórico' : `Últimos ${state.period} dias`;

    const latestPrimary = [...primaryPoints].reverse().find(point => validNumber(point[state.metric]))?.[state.metric];
    const latestCompare = hasCompare ? [...comparisonPoints].reverse().find(point => validNumber(point[state.metric]))?.[state.metric] : null;

    const formatLegendText = (ticker, value) => {
      if (!validNumber(value)) return escapeHTML(ticker);
      return `${escapeHTML(ticker)}: <strong>${formatValue(state.type, state.metric, value)}</strong>`;
    };

    const primaryLabel = formatLegendText(state.ticker, latestPrimary);
    const compareLabel = hasCompare ? formatLegendText(state.compare, latestCompare) : '';

    let legendHTML = `<span class="legend-item"><i class="legend-dot"></i><span id="mainLegendPrimary">${primaryLabel}</span></span>${hasCompare ? `<span class="legend-item"><i class="legend-dot secondary"></i><span id="mainLegendCompare">${compareLabel}</span></span>` : ''}`;
    if (showValuation) {
      const latestGraham = [...primaryPoints].reverse().find(point => validNumber(point.graham))?.graham;
      const latestBazin = [...primaryPoints].reverse().find(point => validNumber(point.bazin))?.bazin;
      const grahamLabel = latestGraham ? `Justo Graham: <strong>${formatValue(state.type, 'price', latestGraham)}</strong>` : 'Justo Graham';
      const bazinLabel = latestBazin ? `Teto Bazin: <strong>${formatValue(state.type, 'price', latestBazin)}</strong>` : 'Teto Bazin';
      legendHTML += `
        <span class="legend-item"><i class="legend-dot graham"></i><span>${grahamLabel}</span></span>
        <span class="legend-item"><i class="legend-dot bazin"></i><span>${bazinLabel}</span></span>
      `;
    }
    $('#chartLegend').innerHTML = legendHTML;

    const container = $('#mainChart');
    if (!geometry) { container.innerHTML = '<div class="chart-empty">Sem valores válidos para esta métrica.</div>'; return; }

    const W = 900, H = 330, P = { l: 62, r: 20, t: 18, b: 38 };
    const x = dateIndex => P.l + ((dateIndex - geometry.dateMin) / (geometry.dateMax - geometry.dateMin)) * (W - P.l - P.r);
    const y = value => P.t + ((geometry.max - value) / (geometry.max - geometry.min)) * (H - P.t - P.b);
    function pathFor(values) {
      let started = false;
      return values.map(point => {
        if (!validNumber(point.chartValue)) { started = false; return ''; }
        const command = started ? 'L' : 'M'; started = true;
        return `${command}${x(point.dateIndex).toFixed(1)},${y(point.chartValue).toFixed(1)}`;
      }).join(' ');
    }
    const ticks = Array.from({ length: 5 }, (_, index) => geometry.min + ((geometry.max - geometry.min) * index / 4));
    const dateTicks = Array.from({ length: 4 }, (_, index) => Math.round(geometry.dateMin + ((geometry.dateMax - geometry.dateMin) * index / 3)));
    container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="areaGradient" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".22"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>
      ${ticks.map(value => `<line class="chart-grid" x1="${P.l}" x2="${W - P.r}" y1="${y(value)}" y2="${y(value)}"/><text class="chart-axis-label" x="${P.l - 8}" y="${y(value) + 4}" text-anchor="end">${geometry.normalize ? signed(value) : escapeHTML(formatValue(state.type, state.metric, value))}</text>`).join('')}
      ${dateTicks.map(index => {
        const d = data.dates[index];
        if (!d) return '';
        const rangeDays = geometry.dateMax - geometry.dateMin;
        const text = rangeDays > 365 ? d.slice(2, 7).replace('-', '/') : d.slice(5).replace('-', '/');
        return `<text class="chart-axis-label" x="${x(index)}" y="${H - 10}" text-anchor="middle">${escapeHTML(text)}</text>`;
      }).join('')}
      ${geometry.prepared.map(series => {
        if (series.isValuation) {
          return `<path class="chart-line valuation ${series.valuationType}" d="${pathFor(series.values)}"/>`;
        }
        return `<path class="chart-line ${series.secondary ? 'secondary' : ''}" d="${pathFor(series.values)}"/>`;
      }).join('')}
      <line class="chart-crosshair" x1="0" x2="0" y1="${P.t}" y2="${H - P.b}" visibility="hidden"/>
      <rect class="chart-hit" x="${P.l}" y="${P.t}" width="${W - P.l - P.r}" height="${H - P.t - P.b}"/>
    </svg>`;
    const svg = container.querySelector('svg');
    const hit = svg.querySelector('.chart-hit');
    const crosshair = svg.querySelector('.chart-crosshair');

    const primaryLegendEl = $('#mainLegendPrimary');
    const compareLegendEl = $('#mainLegendCompare');

    hit.addEventListener('pointermove', event => {
      const rect = svg.getBoundingClientRect();
      const svgX = ((event.clientX - rect.left) / rect.width) * W;
      const targetIndex = Math.round(geometry.dateMin + ((svgX - P.l) / (W - P.l - P.r)) * (geometry.dateMax - geometry.dateMin));
      const primary = geometry.prepared[0].values.reduce((best, point) => Math.abs(point.dateIndex - targetIndex) < Math.abs(best.dateIndex - targetIndex) ? point : best, geometry.prepared[0].values[0]);
      if (!primary) return;
      crosshair.setAttribute('x1', x(primary.dateIndex)); crosshair.setAttribute('x2', x(primary.dateIndex)); crosshair.setAttribute('visibility', 'visible');

      const primaryVal = primary[state.metric];
      const comparePoint = hasCompare ? geometry.prepared[1].values.reduce((best, candidate) => Math.abs(candidate.dateIndex - primary.dateIndex) < Math.abs(best.dateIndex - primary.dateIndex) ? candidate : best, geometry.prepared[1].values[0]) : null;
      const compareVal = comparePoint ? comparePoint[state.metric] : null;

      primaryLegendEl.innerHTML = formatLegendText(state.ticker, primaryVal);
      if (hasCompare && compareLegendEl) {
        compareLegendEl.innerHTML = formatLegendText(state.compare, compareVal);
      }

      const rows = geometry.prepared.map(series => {
        const point = series.values.reduce((best, candidate) => Math.abs(candidate.dateIndex - primary.dateIndex) < Math.abs(best.dateIndex - primary.dateIndex) ? candidate : best, series.values[0]);
        const name = series.valuationType === 'graham' ? 'Justo Graham' : (series.valuationType === 'bazin' ? 'Teto Bazin' : series.ticker);
        return `<div>${escapeHTML(name)}: <b>${geometry.normalize ? signed(point.chartValue) : escapeHTML(formatValue(state.type, state.metric, point[state.metric]))}</b></div>`;
      }).join('');
      tooltip.innerHTML = `<strong>${formatDate(primary.date)}</strong>${rows}`;
      tooltip.hidden = false; tooltip.style.left = `${Math.min(event.clientX + 14, innerWidth - 250)}px`; tooltip.style.top = `${Math.max(10, event.clientY - 70)}px`;
    });
    hit.addEventListener('pointerleave', () => {
      primaryLegendEl.innerHTML = formatLegendText(state.ticker, latestPrimary);
      if (hasCompare && compareLegendEl) {
        compareLegendEl.innerHTML = formatLegendText(state.compare, latestCompare);
      }
      crosshair.setAttribute('visibility', 'hidden'); tooltip.hidden = true;
    });
  }

  function sparkline(primaryPoints, comparisonPoints, metric) {
    const hasCompare = comparisonPoints && comparisonPoints.length > 0;
    const seriesList = [
      { ticker: state.ticker, points: primaryPoints, secondary: false },
      ...(hasCompare ? [{ ticker: state.compare, points: comparisonPoints, secondary: true }] : [])
    ];
    const geometry = chartGeometry(seriesList, metric, hasCompare, 50);
    if (!geometry) return '<div class="chart-empty" style="height:70px">Poucos dados</div>';

    const H = 60, W = 100, padding = 6;
    const x = dateIndex => ((dateIndex - geometry.dateMin) / (geometry.dateMax - geometry.dateMin)) * W;
    const y = val => padding + ((geometry.max - val) / (geometry.max - geometry.min)) * (H - padding * 2);

    function pathFor(values) {
      let started = false;
      return values.map(point => {
        if (!validNumber(point.chartValue)) { started = false; return ''; }
        const command = started ? 'L' : 'M'; started = true;
        return `${command}${x(point.dateIndex).toFixed(1)},${y(point.chartValue).toFixed(1)}`;
      }).join(' ');
    }

    return `<svg viewBox="0 0 100 60" preserveAspectRatio="none" aria-hidden="true">
      <line class="chart-grid" x1="0" x2="100" y1="56" y2="56"/>
      ${geometry.prepared.map(series => `<path class="${series.secondary ? 'secondary' : ''}" d="${pathFor(series.values)}"/>`).join('')}
      <line class="sparkline-crosshair" x1="0" x2="0" y1="0" y2="56" visibility="hidden"/>
      <rect class="sparkline-hit" x="0" y="0" width="100" height="60" fill="transparent"/>
    </svg>`;
  }

  function renderMiniCharts(primaryPoints) {
    const comparisonPoints = state.compare ? filterPeriod(decodeSeries(state.type, state.compare)) : [];
    const metrics = ['price', 'dy', 'score', 'pvp'];
    $('#miniCharts').innerHTML = metrics.map(metric => {
      const latest = [...primaryPoints].reverse().find(point => validNumber(point[metric]))?.[metric];
      return `<article class="mini-card" data-metric="${metric}"><div class="mini-top"><span class="mini-title">${metricCatalog[state.type][metric][0]}</span><strong class="mini-value">${formatValue(state.type, metric, latest)}</strong></div><div class="sparkline">${sparkline(primaryPoints, comparisonPoints, metric)}</div></article>`;
    }).join('');

    document.querySelectorAll('.mini-card').forEach(card => {
      const metric = card.dataset.metric;
      const hasCompare = comparisonPoints && comparisonPoints.length > 0;
      const seriesList = [
        { ticker: state.ticker, points: primaryPoints, secondary: false },
        ...(hasCompare ? [{ ticker: state.compare, points: comparisonPoints, secondary: true }] : [])
      ];
      const geometry = chartGeometry(seriesList, metric, hasCompare, 50);
      if (!geometry) return;

      const latestVal = [...primaryPoints].reverse().find(point => validNumber(point[metric]))?.[metric];
      const latestText = formatValue(state.type, metric, latestVal);
      const valueEl = card.querySelector('.mini-value');
      const svg = card.querySelector('svg');
      const hit = svg.querySelector('.sparkline-hit');
      const crosshair = svg.querySelector('.sparkline-crosshair');

      hit.addEventListener('pointermove', event => {
        const rect = svg.getBoundingClientRect();
        const pct = (event.clientX - rect.left) / rect.width;
        const targetDateIndex = Math.round(geometry.dateMin + pct * (geometry.dateMax - geometry.dateMin));
        const primaryPoint = primaryPoints.reduce((best, point) => Math.abs(point.dateIndex - targetDateIndex) < Math.abs(best.dateIndex - targetDateIndex) ? point : best, primaryPoints[0]);
        if (!primaryPoint) return;

        const xPos = ((primaryPoint.dateIndex - geometry.dateMin) / (geometry.dateMax - geometry.dateMin) * 100).toFixed(1);
        crosshair.setAttribute('x1', xPos);
        crosshair.setAttribute('x2', xPos);
        crosshair.setAttribute('visibility', 'visible');

        let tooltipRows = '';
        if (hasCompare) {
          const compPoint = comparisonPoints.reduce((best, point) => Math.abs(point.dateIndex - primaryPoint.dateIndex) < Math.abs(best.dateIndex - primaryPoint.dateIndex) ? point : best, comparisonPoints[0]);
          const primaryVal = primaryPoint[metric];
          const compVal = compPoint ? compPoint[metric] : null;

          valueEl.innerHTML = `<span style="color: var(--accent);">${formatValue(state.type, metric, primaryVal)}</span> · <span style="color: var(--blue); font-size: 0.85em;">${formatValue(state.type, metric, compVal)}</span>`;

          const formatChange = (seriesIndex, point) => geometry.normalize
            ? ` (${signed(percentChange(geometry.prepared[seriesIndex].values[0].price, point))})` : '';

          tooltipRows = `
            <div>${escapeHTML(state.ticker)}: <b>${formatValue(state.type, metric, primaryVal)}</b>${formatChange(0, primaryVal)}</div>
            <div>${escapeHTML(state.compare)}: <b>${formatValue(state.type, metric, compVal)}</b>${formatChange(1, compVal)}</div>
          `;
        } else {
          valueEl.textContent = formatValue(state.type, metric, primaryPoint[metric]);
          tooltipRows = `<div>${metricCatalog[state.type][metric][0]}: <b>${formatValue(state.type, metric, primaryPoint[metric])}</b></div>`;
        }

        tooltip.innerHTML = `<strong>${formatDate(primaryPoint.date)}</strong>${tooltipRows}`;
        tooltip.hidden = false;
        tooltip.style.left = `${Math.min(event.clientX + 14, innerWidth - 250)}px`;
        tooltip.style.top = `${Math.max(10, event.clientY - 70)}px`;
      });

      hit.addEventListener('pointerleave', () => {
        valueEl.innerHTML = latestText;
        crosshair.setAttribute('visibility', 'hidden');
        tooltip.hidden = true;
      });
    });
  }

  function getPeriodStats(ticker, type) {
    const allPoints = decodeSeries(type, ticker);
    const points = filterPeriod(allPoints);
    if (!points.length) return null;

    const dys = points.map(p => p.dy).filter(validNumber);
    const scores = points.map(p => p.score).filter(validNumber);
    const pvps = points.map(p => p.pvp).filter(value => validNumber(value) && value > 0);

    const firstPrice = [...points].find(p => validNumber(p.price));
    const lastPrice = [...points].reverse().find(p => validNumber(p.price));

    const priceMinPoint = points.reduce((best, point) => validNumber(point.price) && (!best || point.price < best.price) ? point : best, null);
    const priceMaxPoint = points.reduce((best, point) => validNumber(point.price) && (!best || point.price > best.price) ? point : best, null);

    const dyMaxPoint = points.reduce((best, point) => validNumber(point.dy) && (!best || point.dy > best.dy) ? point : best, null);

    const avgDy = average(dys);
    const avgPvp = average(pvps);
    const avgScore = average(scores);

    let specificStats = {};
    if (type === 'stock') {
      const roes = points.map(p => p.roe).filter(validNumber);
      const roics = points.map(p => p.roic).filter(validNumber);
      specificStats = {
        avgRoe: average(roes),
        avgRoic: average(roics),
      };
    } else {
      const vacancies = points.map(p => p.vacancy).filter(validNumber);
      const capRates = points.map(p => p.capRate).filter(validNumber);
      specificStats = {
        avgVacancy: average(vacancies),
        maxVacancy: vacancies.length ? Math.max(...vacancies) : null,
        avgCapRate: average(capRates),
        avgFfoYield: average(points.map(p => p.ffoYield).filter(validNumber)),
        avgExpense: average(points.map(p => p.expenseRatio).filter(validNumber))
      };
    }

    return {
      ticker,
      pointsCount: points.length,
      firstDate: points[0].date,
      lastDate: points.at(-1).date,
      priceChange: percentChange(firstPrice?.price, lastPrice?.price),
      priceMinPoint,
      priceMaxPoint,
      dyMaxPoint,
      avgDy,
      avgPvp,
      avgScore,
      ...specificStats
    };
  }

  function renderInsights(primaryPoints) {
    const card = $('#insightsCard');
    const primaryStats = getPeriodStats(state.ticker, state.type);
    if (!primaryStats) {
      card.style.display = 'none';
      return;
    }

    const hasCompare = state.compare && data.series[state.type][state.compare];
    const compareStats = hasCompare ? getPeriodStats(state.compare, state.type) : null;

    if (!hasCompare) {
      let specificHTML = '';
      if (state.type === 'stock') {
        specificHTML = `
          <div class="insight-block">
            <span class="insight-label">Rentabilidade Contábil Média</span>
            <span class="insight-value">ROE: ${formatSummary(primaryStats.avgRoe, 1, '%')} · ROIC: ${formatSummary(primaryStats.avgRoic, 1, '%')}</span>
            <span class="insight-detail">Média de eficiência e retorno sobre capital investido no período.</span>
          </div>
        `;
      } else if (!hasVacancyData) {
        specificHTML = `
          <div class="insight-block">
            <span class="insight-label">Geração de caixa e custo</span>
            <span class="insight-value">FCF Yield médio: ${formatSummary(primaryStats.avgFfoYield, 1, '%')}</span>
            <span class="insight-detail">Taxa de administração média: <strong>${formatSummary(primaryStats.avgExpense, 2, '%')}</strong> (FCF para REITs, taxa para ETFs)</span>
          </div>
        `;
      } else {
        specificHTML = `
          <div class="insight-block">
            <span class="insight-label">Vacância e Retorno Imobiliário</span>
            <span class="insight-value">Vacância Média: ${formatSummary(primaryStats.avgVacancy, 1, '%')}</span>
            <span class="insight-detail">Pico de vacância física: <strong>${formatSummary(primaryStats.maxVacancy, 1, '%')}</strong> · Cap Rate Médio: <strong>${formatSummary(primaryStats.avgCapRate, 1, '%')}</strong></span>
          </div>
        `;
      }

      card.innerHTML = `
        <h3 class="insights-title">💡 Insights Históricos do Período</h3>
        <div class="insights-grid">
          <div class="insight-block">
            <span class="insight-label">Comportamento de Preço</span>
            <span class="insight-value">${signed(primaryStats.priceChange)} no período</span>
            <span class="insight-detail">Mín: <strong>${formatValue(state.type, 'price', primaryStats.priceMinPoint?.price)}</strong> (em ${formatDate(primaryStats.priceMinPoint?.date)})<br>Máx: <strong>${formatValue(state.type, 'price', primaryStats.priceMaxPoint?.price)}</strong> (em ${formatDate(primaryStats.priceMaxPoint?.date)})</span>
          </div>
          <div class="insight-block">
            <span class="insight-label">Retorno de Dividendos (DY)</span>
            <span class="insight-value">Yield Médio: ${formatSummary(primaryStats.avgDy, 2, '%')}</span>
            <span class="insight-detail">Pico de Yield: <strong>${formatValue(state.type, 'dy', primaryStats.dyMaxPoint?.dy)}</strong> (em ${formatDate(primaryStats.dyMaxPoint?.date)})</span>
          </div>
          <div class="insight-block">
            <span class="insight-label">Fundamentos (Score & Múltiplos)</span>
            <span class="insight-value">Score Médio: ${formatSummary(primaryStats.avgScore, 1)} / P/VP Médio: ${formatSummary(primaryStats.avgPvp, 2, 'x')}</span>
            <span class="insight-detail">Demonstra a estabilidade patrimonial e de nota no período.</span>
          </div>
          ${specificHTML}
        </div>
      `;
    } else {
      const compareRow = (label, pVal, cVal, formatter, lowerIsBetter = false) => {
        let winnerHTML = '';
        if (validNumber(pVal) && validNumber(cVal)) {
          const diff = pVal - cVal;
          const pWins = lowerIsBetter ? diff < 0 : diff > 0;
          const isDraw = Math.abs(diff) < 0.001;
          if (isDraw) {
            winnerHTML = `<span class="winner-badge draw">Empate</span>`;
          } else if (pWins) {
            winnerHTML = `<span class="winner-badge primary">${escapeHTML(state.ticker)} (+${Math.abs(diff).toFixed(1)}${label.includes('%') ? '%' : ''})</span>`;
          } else {
            winnerHTML = `<span class="winner-badge compare">${escapeHTML(state.compare)} (+${Math.abs(diff).toFixed(1)}${label.includes('%') ? '%' : ''})</span>`;
          }
        }
        return `
          <tr>
            <td><strong>${label}</strong></td>
            <td style="color: var(--accent); font-weight: 750;">${validNumber(pVal) ? formatter(pVal) : 'N/D'}</td>
            <td style="color: var(--blue); font-weight: 750;">${validNumber(cVal) ? formatter(cVal) : 'N/D'}</td>
            <td>${winnerHTML}</td>
          </tr>
        `;
      };

      let specificRows = '';
      if (state.type === 'stock') {
        specificRows = `
          ${compareRow('ROE Médio', primaryStats.avgRoe, compareStats?.avgRoe, v => `${v.toFixed(1)}%`)}
          ${compareRow('ROIC Médio', primaryStats.avgRoic, compareStats?.avgRoic, v => `${v.toFixed(1)}%`)}
        `;
      } else if (!hasVacancyData) {
        specificRows = `
          ${compareRow('FCF Yield Médio', primaryStats.avgFfoYield, compareStats?.avgFfoYield, v => `${v.toFixed(1)}%`)}
          ${compareRow('Taxa de Adm. Média', primaryStats.avgExpense, compareStats?.avgExpense, v => `${v.toFixed(2)}%`, true)}
        `;
      } else {
        specificRows = `
          ${compareRow('Vacância Média', primaryStats.avgVacancy, compareStats?.avgVacancy, v => `${v.toFixed(1)}%`, true)}
          ${compareRow('Cap Rate Médio', primaryStats.avgCapRate, compareStats?.avgCapRate, v => `${v.toFixed(1)}%`)}
        `;
      }

      card.innerHTML = `
        <h3 class="insights-title">📊 Comparativo Médio do Período</h3>
        <div class="insights-table-wrap">
          <table class="insights-table">
            <thead>
              <tr>
                <th>Indicador (Média do Período)</th>
                <th style="color: var(--accent);">${escapeHTML(state.ticker)}</th>
                <th style="color: var(--blue);">${escapeHTML(state.compare)}</th>
                <th>Destaque</th>
              </tr>
            </thead>
            <tbody>
              ${compareRow('Variação do preço', primaryStats.priceChange, compareStats?.priceChange, v => signed(v))}
              ${compareRow('Dividend Yield Médio', primaryStats.avgDy, compareStats?.avgDy, v => `${v.toFixed(2)}%`)}
              ${compareRow('Score de Fundamentos', primaryStats.avgScore, compareStats?.avgScore, v => v.toFixed(1))}
              ${compareRow('P/VP Médio', primaryStats.avgPvp, compareStats?.avgPvp, v => `${v.toFixed(2)}x`, true)}
              ${specificRows}
            </tbody>
          </table>
        </div>
      `;
    }
    card.style.display = 'flex';
  }

  function renderTimeline(points) {
    const changes = [];
    let previous = '';
    for (const point of points) {
      const current = [translateLabel(point.signal), translateLabel(point.category)].filter(Boolean).join(' · ');
      if (current && current !== previous) { changes.push({ date: point.date, value: current }); previous = current; }
    }
    $('#timeline').innerHTML = changes.length ? changes.slice().reverse().map(change => `<div class="timeline-item"><span class="timeline-date">${formatDate(change.date)}</span><span class="timeline-value">${escapeHTML(change.value)}</span></div>`).join('') : '<p class="muted">Nenhuma mudança de sinal registrada.</p>';
  }

  function renderMacro() {
    let economy = data.economy.map(([dateIndex, selic, dollar]) => ({ dateIndex, date: data.dates[dateIndex], selic, dollar }));
    if (state.mode === 'local') {
      economy = economy.filter(point => point.date >= market.localStart);
    }
    const points = filterPeriod(economy);
    const selic = points.filter(point => validNumber(point.selic));
    const dollar = points.filter(point => validNumber(point.dollar));
    const normalize = values => {
      const first = values[0]?.value;
      return values.map(item => ({ ...item, normalized: first ? ((item.value / first) - 1) * 100 : 0 }));
    };
    const series = [
      ...normalize(selic.map(point => ({ dateIndex: point.dateIndex, value: point.selic }))).map(point => ({ ...point, type: 'selic' })),
      ...normalize(dollar.map(point => ({ dateIndex: point.dateIndex, value: point.dollar }))).map(point => ({ ...point, type: 'dollar' }))
    ];
    const container = $('#macroChart');
    if (!series.length) { container.innerHTML = '<p class="muted">Contexto macro indisponível.</p>'; return; }

    const minDate = Math.min(...series.map(point => point.dateIndex)), maxDate = Math.max(...series.map(point => point.dateIndex), minDate + 1);
    let min = Math.min(...series.map(point => point.normalized)), max = Math.max(...series.map(point => point.normalized)); if (min === max) { min--; max++; }

    const xCoord = dateIndex => ((dateIndex - minDate) / (maxDate - minDate) * 100).toFixed(1);
    const path = type => series.filter(point => point.type === type).map((point, index) => `${index ? 'L' : 'M'}${xCoord(point.dateIndex)},${(90 - ((point.normalized - min) / (max - min) * 78)).toFixed(1)}`).join(' ');

    const latestSelic = selic.at(-1)?.selic, latestDollar = dollar.at(-1)?.dollar;
    const latestSelicText = formatValue('stock', 'dy', latestSelic);
    const latestDollarText = formatBrlRate(latestDollar);

    container.innerHTML = `<div class="legend" id="macroLegend"><span class="legend-item"><i class="legend-dot"></i>${market.rateLabel} <strong id="macroSelicVal">${latestSelicText}</strong></span><span class="legend-item"><i class="legend-dot secondary"></i>Dólar <strong id="macroDollarVal">${latestDollarText}</strong></span></div><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <line class="chart-grid" x1="0" x2="100" y1="90" y2="90"/>
      <path class="chart-line" d="${path('selic')}"/>
      <path class="chart-line secondary" d="${path('dollar')}"/>
      <line class="sparkline-crosshair" x1="0" x2="0" y1="0" y2="90" visibility="hidden"/>
      <rect class="sparkline-hit" x="0" y="0" width="100" height="100" fill="transparent"/>
    </svg>`;

    const svg = container.querySelector('svg');
    const hit = svg.querySelector('.sparkline-hit');
    const crosshair = svg.querySelector('.sparkline-crosshair');
    const selicValEl = $('#macroSelicVal');
    const dollarValEl = $('#macroDollarVal');

    hit.addEventListener('pointermove', event => {
      const rect = svg.getBoundingClientRect();
      const pct = (event.clientX - rect.left) / rect.width;
      const targetDateIndex = Math.round(minDate + pct * (maxDate - minDate));

      const closestPoint = points.reduce((best, point) => Math.abs(point.dateIndex - targetDateIndex) < Math.abs(best.dateIndex - targetDateIndex) ? point : best, points[0]);
      if (!closestPoint) return;

      const selicVal = formatValue('stock', 'dy', closestPoint.selic);
      const dollarVal = formatBrlRate(closestPoint.dollar);

      selicValEl.textContent = selicVal;
      dollarValEl.textContent = dollarVal;

      const xPos = xCoord(closestPoint.dateIndex);
      crosshair.setAttribute('x1', xPos);
      crosshair.setAttribute('x2', xPos);
      crosshair.setAttribute('visibility', 'visible');

      tooltip.innerHTML = `<strong>${formatDate(closestPoint.date)}</strong><div>${market.rateLabel}: <b>${selicVal}</b></div><div>Dólar: <b>${dollarVal}</b></div>`;
      tooltip.hidden = false;
      tooltip.style.left = `${Math.min(event.clientX + 14, innerWidth - 250)}px`;
      tooltip.style.top = `${Math.max(10, event.clientY - 90)}px`;
    });

    hit.addEventListener('pointerleave', () => {
      selicValEl.textContent = latestSelicText;
      dollarValEl.textContent = latestDollarText;
      crosshair.setAttribute('visibility', 'hidden');
      tooltip.hidden = true;
    });
  }

  function calculateRanking() {
    const rows = Object.keys(data.series[state.type]).map(ticker => {
      const points = filterPeriod(decodeSeries(state.type, ticker));
      const [firstPrice, lastPrice] = firstLastValid(points, 'price');
      const [firstScore, lastScore] = firstLastValid(points, 'score');
      const latestDy = [...points].reverse().find(point => validNumber(point.dy))?.dy;
      return { ticker, priceChange: percentChange(firstPrice?.price, lastPrice?.price), scoreChange: validNumber(firstScore?.score) && validNumber(lastScore?.score) ? lastScore.score - firstScore.score : null, dy: latestDy };
    });
    const top = (field, direction = -1) => rows.filter(row => validNumber(row[field])).sort((a, b) => (a[field] - b[field]) * direction).slice(0, 5);
    return [
      ['Maiores altas', top('priceChange'), 'priceChange', value => signed(value)],
      ['Maiores quedas', top('priceChange', 1), 'priceChange', value => signed(value)],
      ['Maiores DY', top('dy'), 'dy', value => formatValue(state.type, 'dy', value)],
      ['Evolução de score', top('scoreChange'), 'scoreChange', value => signed(value, '')]
    ];
  }

  function renderRankings() {
    $('#rankingGrid').innerHTML = calculateRanking().map(([title, rows, field, formatter]) => `<article class="ranking-card"><p class="eyebrow">${state.type === 'stock' ? 'Ações' : market.fundPlural.charAt(0).toUpperCase() + market.fundPlural.slice(1)}</p><h2>${title}</h2><div class="ranking-list">${rows.map((row, index) => `<button class="ranking-row" type="button" data-ticker="${escapeHTML(row.ticker)}"><span class="rank">0${index + 1}</span><span class="ranking-ticker">${escapeHTML(row.ticker)}</span><span class="ranking-value ${row[field] < 0 ? 'negative' : ''}">${formatter(row[field])}</span></button>`).join('')}</div></article>`).join('');
    document.querySelectorAll('.ranking-row').forEach(button => button.addEventListener('click', () => { state.ticker = button.dataset.ticker; state.compare = ''; update(); scrollTo({ top: 0, behavior: 'smooth' }); }));
  }

  function renderQuality() {
    const accepted = data.meta.accepted.stock + data.meta.accepted.fund;
    $('#qualityGrid').innerHTML = [
      ['Aproveitamento', `${((accepted / data.meta.sourceFiles) * 100).toFixed(1)}%`, `${accepted} de ${data.meta.sourceFiles} snapshots`],
      ['Rejeições', data.meta.rejected.length, 'Snapshots abaixo do mínimo ou estruturalmente inválidos'],
      ['Cobertura', data.dates.length, `${data.meta.range.from} a ${data.meta.range.to}`]
    ].map(([label, value, detail]) => `<article class="quality-card"><span class="stat-label">${label}</span><strong class="stat-value">${value}</strong><span class="stat-detail">${detail}</span></article>`).join('');
    $('#rejectedList').innerHTML = data.meta.rejected.map(item => `<div class="rejected-row"><span>${escapeHTML(item.date)}</span><span>${item.type === 'stock' ? 'Ação' : 'Fundo'}</span><span>${escapeHTML(item.reason)}</span><span>${item.count ?? '—'} / mín. ${item.minimum ?? '—'}</span></div>`).join('');
  }

  function downloadSimple() {
    const points = decodeSeries(state.type, state.ticker);
    const fields = data.fields[state.type];
    const rows = [['date', ...fields], ...points.map(point => [point.date, ...fields.map(field => point[field] ?? '')])];
    const csv = rows.map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `${state.ticker}-historico.csv`; link.click(); URL.revokeObjectURL(link.href);
    showToast(`Série de ${state.ticker} exportada.`);
  }

  function downloadFullTemporal() {
    const originalMode = state.mode;
    state.mode = 'extended';
    const points = decodeSeries(state.type, state.ticker);
    state.mode = originalMode;

    const fields = data.fields[state.type];
    const rows = [['date', ...fields], ...points.map(point => [point.date, ...fields.map(field => point[field] ?? '')])];
    const csv = rows.map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `${state.ticker}-historico-completo.csv`; link.click(); URL.revokeObjectURL(link.href);
    showToast(`Série completa de ${state.ticker} exportada.`);
  }

  function downloadRichReport() {
    const primaryStats = getPeriodStats(state.ticker, state.type);
    const primaryBuy = getBuyMomentData(state.ticker, state.type);
    if (!primaryStats || !primaryBuy) return;

    const hasCompare = state.compare && data.series[state.type][state.compare];
    const compareStats = hasCompare ? getPeriodStats(state.compare, state.type) : null;
    const compareBuy = hasCompare ? getBuyMomentData(state.compare, state.type) : null;

    const csvLines = [];
    csvLines.push(`# ${market.title} - RELATÓRIO ANALÍTICO HISTÓRICO`);
    csvLines.push(`# Gerado em: ${new Date().toLocaleDateString('pt-BR')}`);
    csvLines.push(`# Período análise: ${formatDate(primaryStats.firstDate)} a ${formatDate(primaryStats.lastDate)}`);
    csvLines.push(`#`);

    csvLines.push(`# === AVALIAÇÃO DE MOMENTO DE COMPRA ===`);
    if (compareBuy) {
      let verdict = 'Empate';
      if (primaryBuy.score > compareBuy.score) {
        verdict = `${state.ticker} é a melhor opção`;
      } else if (compareBuy.score > primaryBuy.score) {
        verdict = `${state.compare} é a melhor opção`;
      }
      csvLines.push(`# Veredito comparativo: ${verdict}`);
      csvLines.push(`# Ativo;Classificação;Score Atratividade;Preço Atual;Score Fundamentos;P/VP Atual;Dividend Yield`);
      
      const formatBuyRow = (buy) => {
        const pvpStr = validNumber(buy.currentPvp) ? `${buy.currentPvp.toFixed(2)}x` : 'N/D';
        const dyStr = validNumber(buy.currentDy) ? `${buy.currentDy.toFixed(2)}%` : 'N/D';
        const priceStr = validNumber(buy.currentPrice) ? `${CUR} ${buy.currentPrice.toFixed(2)}` : 'N/D';
        return `# ${buy.ticker};${buy.statusLabel};${buy.score}/100;${priceStr};${formatSummary(buy.currentScore)};${pvpStr};${dyStr}`;
      };

      csvLines.push(formatBuyRow(primaryBuy));
      csvLines.push(formatBuyRow(compareBuy));
    } else {
      csvLines.push(`# Ativo: ${state.ticker}`);
      csvLines.push(`# Classificação: ${primaryBuy.statusLabel}`);
      csvLines.push(`# Score de Atratividade: ${primaryBuy.score}/100`);
      csvLines.push(`# Preço Atual: ${formatValue(state.type, 'price', primaryBuy.currentPrice)}`);
      csvLines.push(`# Score de Fundamentos: ${formatSummary(primaryBuy.currentScore)}`);
      csvLines.push(`# P/VP Atual: ${validNumber(primaryBuy.currentPvp) ? primaryBuy.currentPvp.toFixed(2) + 'x' : 'N/D'}`);
      csvLines.push(`# Dividend Yield Atual: ${validNumber(primaryBuy.currentDy) ? primaryBuy.currentDy.toFixed(2) + '%' : 'N/D'}`);
      primaryBuy.reasons.forEach(detail => {
        const cleanDetail = detail.replace(/<\/?[^>]+(>|$)/g, "");
        csvLines.push(`# - ${cleanDetail}`);
      });
    }
    csvLines.push(`#`);

    csvLines.push(`# === INSIGHTS E MÉDIAS DO PERÍODO ===`);
    const pushRow = (label, pVal, cVal, suffix = '', lowerIsBetter = false) => {
      const pText = formatSummary(pVal, 2, suffix);
      if (!hasCompare) {
        csvLines.push(`# ${label}: ${pText}`);
        return;
      }
      const cText = formatSummary(cVal, 2, suffix);
      let comparison = '';
      if (validNumber(pVal) && validNumber(cVal)) {
        const diff = pVal - cVal;
        const pWins = lowerIsBetter ? diff < 0 : diff > 0;
        const isDraw = Math.abs(diff) < 0.001;
        const winner = isDraw ? 'Empate' : (pWins ? state.ticker : state.compare);
        comparison = `Destaque: ${winner} (dif: ${Math.abs(diff).toFixed(2)}${suffix})`;
      }
      csvLines.push(`# ${label};${pText};${cText};${comparison}`);
    };

    if (hasCompare) {
      csvLines.push(`# Indicador;${state.ticker};${state.compare};Destaque`);
    }

    pushRow('Variação do preço', primaryStats.priceChange, compareStats?.priceChange, '%');
    pushRow('Dividend Yield Médio', primaryStats.avgDy, compareStats?.avgDy, '%');
    pushRow('Score de Fundamentos Médio', primaryStats.avgScore, compareStats?.avgScore);
    pushRow('P/VP Médio', primaryStats.avgPvp, compareStats?.avgPvp, 'x', true);

    if (state.type === 'stock') {
      pushRow('ROE Médio', primaryStats.avgRoe, compareStats?.avgRoe, '%');
      pushRow('ROIC Médio', primaryStats.avgRoic, compareStats?.avgRoic, '%');
    } else {
      if (hasVacancyData) {
        pushRow('Vacância Média', primaryStats.avgVacancy, compareStats?.avgVacancy, '%', true);
        pushRow('Cap Rate Médio', primaryStats.avgCapRate, compareStats?.avgCapRate, '%');
      } else {
        pushRow('FCF Yield Médio', primaryStats.avgFfoYield, compareStats?.avgFfoYield, '%');
        pushRow('Taxa de Adm. Média', primaryStats.avgExpense, compareStats?.avgExpense, '%', true);
      }
    }
    csvLines.push(`#`);

    csvLines.push(`# === SÉRIE TEMPORAL DETALHADA ===`);
    const primaryPoints = filterPeriod(decodeSeries(state.type, state.ticker));
    const comparePoints = hasCompare ? filterPeriod(decodeSeries(state.type, state.compare)) : [];
    
    const fields = data.fields[state.type];
    
    if (hasCompare) {
      const headers = ['Data'];
      fields.forEach(f => headers.push(`${state.ticker}_${f}`));
      fields.forEach(f => headers.push(`${state.compare}_${f}`));
      csvLines.push(headers.join(';'));

      primaryPoints.forEach(pPoint => {
        const cPoint = comparePoints.find(cp => cp.dateIndex === pPoint.dateIndex) || {};
        const row = [pPoint.date];
        fields.forEach(f => row.push(pPoint[f] ?? ''));
        fields.forEach(f => row.push(cPoint[f] ?? ''));
        csvLines.push(row.map(value => `${String(value).replace(/;/g, ',')}`).join(';'));
      });
    } else {
      csvLines.push(['Data', ...fields].join(';'));
      primaryPoints.forEach(pPoint => {
        const row = [pPoint.date];
        fields.forEach(f => row.push(pPoint[f] ?? ''));
        csvLines.push(row.map(value => `${String(value).replace(/;/g, ',')}`).join(';'));
      });
    }

    const csvContent = csvLines.join('\n');
    const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a'); 
    link.href = URL.createObjectURL(blob); 
    link.download = `${state.ticker}${hasCompare ? `-vs-${state.compare}` : ''}-analise-completa.csv`; 
    link.click(); 
    URL.revokeObjectURL(link.href);
    showToast(`Relatório analítico completo exportado.`);
  }

  function bindEvents() {
    document.querySelectorAll('#assetType button').forEach(button => button.addEventListener('click', () => {
      state.type = button.dataset.type; state.ticker = Object.keys(data.series[state.type]).sort((a, b) => data.series[state.type][b].d.length - data.series[state.type][a].d.length)[0]; state.compare = ''; state.metric = 'price'; update();
    }));
    document.querySelectorAll('#historyModeToggle button').forEach(button => button.addEventListener('click', () => {
      state.mode = button.dataset.mode;
      update();
    }));
    $('#assetSearch').addEventListener('change', event => {
      const ticker = event.target.value.trim().toUpperCase();
      const nextType = data.series.stock[ticker] ? 'stock' : data.series.fund[ticker] ? 'fund' : null;
      if (!nextType) { showToast('Ticker não encontrado no histórico.'); return; }
      if (nextType !== state.type) {
        state.type = nextType;
        state.metric = 'price';
        state.compare = '';
      } else if (state.compare === ticker) {
        state.compare = '';
      }
      state.ticker = ticker;
      update();
    });
    $('#compareAsset').addEventListener('change', event => { state.compare = event.target.value; update(); });
    $('#metricSelect').addEventListener('change', event => { state.metric = event.target.value; update(); });
    $('#periodSelect').addEventListener('change', event => { state.period = event.target.value; update(); });
    
    // Export Dropdown events
    const exportDropdown = $('#exportDropdown');
    const toggleBtn = exportDropdown.querySelector('.dropdown-toggle');
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      exportDropdown.classList.toggle('show');
    });
    document.addEventListener('click', () => {
      exportDropdown.classList.remove('show');
    });

    $('#downloadCsv').addEventListener('click', downloadSimple);
    $('#downloadCsvFull').addEventListener('click', downloadFullTemporal);
    $('#exportRich').addEventListener('click', downloadRichReport);

    const carouselWrap = $('#newsCarouselWrap');
    $('#newsPrevBtn').addEventListener('click', () => {
      carouselWrap.scrollBy({ left: -260 * 2, behavior: 'smooth' });
    });
    $('#newsNextBtn').addEventListener('click', () => {
      carouselWrap.scrollBy({ left: 260 * 2, behavior: 'smooth' });
    });

    $('#themeToggle').addEventListener('click', () => { document.body.classList.toggle('dark'); localStorage.setItem('b3-history-theme', document.body.classList.contains('dark') ? 'dark' : 'light'); });
    $('#toggleRejected').addEventListener('click', event => { const list = $('#rejectedList'); list.hidden = !list.hidden; event.currentTarget.setAttribute('aria-expanded', String(!list.hidden)); event.currentTarget.textContent = list.hidden ? 'Ver snapshots rejeitados' : 'Ocultar snapshots rejeitados'; });

    // Simulator Modal events
    $('#openSimulatorBtn').addEventListener('click', openSimulator);
    $('#closeSimulatorBtn').addEventListener('click', closeSimulator);
    $('#closeSimulatorFooterBtn').addEventListener('click', closeSimulator);
    $('#simulatorModal').addEventListener('click', (e) => {
      if (e.target === $('#simulatorModal')) closeSimulator();
    });

    $('#simInitialCapital').addEventListener('change', (e) => {
      const val = parseFloat(e.target.value);
      if (Number.isFinite(val) && val > 0) { simState.initialCapital = val; updateSimulator(); }
    });
    $('#simPeriodSelect').addEventListener('change', (e) => {
      simState.period = e.target.value;
      if (simState.smartAlloc) calculateSmartWeights();
      updateSimulator();
    });
    $('#simReinvestToggle').addEventListener('change', (e) => {
      simState.reinvest = e.target.checked; updateSimulator();
    });
    $('#simSmartAllocToggle').addEventListener('change', (e) => {
      simState.smartAlloc = e.target.checked;
      if (simState.smartAlloc) {
        calculateSmartWeights();
        showToast('Pesos calculados com os dados disponíveis no início do período.');
      } else {
        rebalanceSimWeightsEqually();
        showToast('Pesos rebalanceados igualmente.');
      }
      updateSimulator();
    });
    $('#simShareModeToggle').addEventListener('change', (e) => {
      simState.shareMode = e.target.checked ? 'integer' : 'fractional';
      $('#simShareModeLabel').textContent = simState.shareMode === 'integer' ? 'Realista (Cotas Inteiras)' : 'Teórico (Fração)';
      showToast(simState.shareMode === 'integer' ? 'Modo Realista: Cotas inteiras + Saldo de Caixa.' : 'Modo Teórico: Frações de cotas.');
      updateSimulator();
    });

    ['simBmCdi', 'simBmIbov', 'simBmIfix', 'simBmDivs'].forEach(id => {
      $(`#${id}`)?.addEventListener('change', () => {
        if (cachedLastBacktestResult) renderSimChart(cachedLastBacktestResult);
      });
    });

    $('#simAddAssetBtn').addEventListener('click', () => {
      const input = $('#simAssetInput');
      const val = input.value.trim();
      if (!val) return;
      addAssetToSimulator(val);
      input.value = '';
    });
    $('#simAssetInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const val = e.target.value.trim();
        if (val) { addAssetToSimulator(val); e.target.value = ''; }
      }
    });

    const simControls = {
      simDcaCapital: 'dcaCapital', simDcaFreq: 'dcaFreq', simDcaInflation: 'dcaInflation',
      simRebalanceStrategy: 'rebalanceStrategy', simTaxMode: 'taxMode'
    };
    Object.entries(simControls).forEach(([id, key]) => {
      $('#' + id).addEventListener('change', event => {
        const control = event.currentTarget;
        if (!control.checkValidity()) return;
        simState[key] = control.type === 'number' ? (control.valueAsNumber || 0) : control.value;
        updateSimulator();
      });
    });
    ['simScaleNominalBtn', 'simScaleNormBtn'].forEach(id => {
      $('#' + id).addEventListener('click', () => {
        simState.scaleMode = id === 'simScaleNormBtn' ? 'normalized' : 'nominal';
        $('#simScaleNominalBtn').classList.toggle('active', simState.scaleMode === 'nominal');
        $('#simScaleNormBtn').classList.toggle('active', simState.scaleMode === 'normalized');
        if (cachedLastBacktestResult) renderSimChart(cachedLastBacktestResult);
      });
    });
    $('#downloadSimCsv').addEventListener('click', downloadSimCsv);
    $('#downloadSimJson').addEventListener('click', downloadSimJson);

    const simExportDropdown = $('#simExportDropdown');
    const simExportToggleBtn = simExportDropdown.querySelector('.dropdown-toggle');
    simExportToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      simExportDropdown.classList.toggle('show');
    });
    document.addEventListener('click', () => {
      simExportDropdown.classList.remove('show');
    });
  }

  // ==========================================
  // MULTI-ASSET SIMULATOR & BACKTEST ENGINE
  // ==========================================

    const simState = {
      initialCapital: 1000,
      dcaCapital: 0,
      dcaFreq: 'none', // 'none', 'monthly', 'quarterly'
      dcaInflation: 0,
      period: 'all',
      rebalanceStrategy: 'none', // 'none', 'monthly', 'quarterly', 'annual', 'deviation'
      taxMode: 'net', // 'net' (Líquido Custos de negociação estimados) ou 'gross' (Bruto)
      reinvest: true,
      smartAlloc: false,
      shareMode: 'fractional', // 'fractional' (Teórico) ou 'integer' (Realista)
      scaleMode: 'nominal', // 'nominal' (R$) ou 'normalized' (Base 100 %)
      items: []
    };

    let cachedLastBacktestResult = null;

    function openSimulator() {
      if (simState.items.length === 0) {
        simState.items = [
          { ticker: state.ticker, type: state.type, weight: state.compare ? 50 : 100 }
        ];
        if (state.compare && data.series[state.type][state.compare]) {
          simState.items.push({ ticker: state.compare, type: state.type, weight: 50 });
        }
      }
      populateSimOptions();
      $('#simulatorModal').hidden = false;
      document.body.style.overflow = 'hidden';
      updateSimulator();
    }

    function closeSimulator() {
      $('#simulatorModal').hidden = true;
      document.body.style.overflow = '';
    }

    function populateSimOptions() {
      const globalAssets = [
        ...Object.keys(data.series.stock).map(ticker => ({ ticker, type: 'stock', label: 'Ação' })),
        ...Object.keys(data.series.fund).map(ticker => ({ ticker, type: 'fund', label: market.fundLabel }))
      ].sort((a, b) => a.ticker.localeCompare(b.ticker));
      
      $('#simAssetOptions').innerHTML = globalAssets.map(asset => `<option value="${escapeHTML(asset.ticker)}" label="${asset.label}"></option>`).join('');
    }

    function addAssetToSimulator(rawInput) {
      if (!rawInput) return;
      const tokens = String(rawInput)
        .split(/[,;\s]+/)
        .map(t => t.trim().toUpperCase())
        .filter(Boolean);

      if (tokens.length === 0) return;

      let addedCount = 0;
      const notFound = [];

      tokens.forEach(ticker => {
        const type = data.series.stock[ticker] ? 'stock' : data.series.fund[ticker] ? 'fund' : null;
        if (!type) {
          notFound.push(ticker);
          return;
        }
        if (!simState.items.some(item => item.ticker === ticker)) {
          simState.items.push({ ticker, type, weight: 0 });
          addedCount++;
        }
      });

      if (addedCount > 0) {
        rebalanceSimWeights();
        showToast(`${addedCount} ativo(s) adicionado(s) à simulação.`);
        updateSimulator();
      }
      if (notFound.length > 0) {
        showToast(`Ativo(s) não encontrado(s): ${notFound.join(', ')}`, 'warning');
      }
    }

    function removeAssetFromSimulator(ticker) {
      if (simState.items.length <= 1) {
        showToast('A simulação exige pelo menos 1 ativo.', 'warning');
        return;
      }
      simState.items = simState.items.filter(item => item.ticker !== ticker);
      rebalanceSimWeights();
      updateSimulator();
    }

    function getHumanSector(ticker, rawCategory, type) {
      const t = String(ticker).toUpperCase();
      if (data.meta.sectors?.[t]) return data.meta.sectors[t];
      if (['PETR4', 'PETR3', 'RECV3', 'PRIO3', 'RRRP3', 'VBBR3', 'UGPA3'].includes(t)) return 'Petróleo, Gás & Biocombustíveis';
      if (['ITUB4', 'BBDC4', 'SANB11', 'BBAS3', 'BPAC11', 'ITSA4'].includes(t)) return 'Bancos & Serviços Financeiros';
      if (['VALE3', 'CSNA3', 'USIM5', 'GGBR4', 'GOAU4'].includes(t)) return 'Mineração, Siderurgia & Metalurgia';
      if (['WEGE3', 'EMBR3', 'ELET3', 'CPFE3', 'TAEE11', 'EQTL3'].includes(t)) return 'Energia Elétrica & Bens Industriais';
      if (['MGLU3', 'LREN3', 'ABEV3', 'JBSS3', 'BRFS3', 'NTCO3'].includes(t)) return 'Consumo & Alimentos';
      if (['HGLG11', 'BTLG11', 'XPLG11', 'ALZR11'].includes(t)) return 'FII Logística & Galpões';
      if (['KNCR11', 'KNHY11', 'HGCR11', 'CPTS11', 'RBRR11'].includes(t)) return 'FII Papel / Crédito Imobiliário';
      if (['HGBS11', 'VISC11', 'XPML11', 'MALL11'].includes(t)) return 'FII Shoppings';
      if (['HGRE11', 'BRCR11', 'PVBI11', 'JSRE11'].includes(t)) return 'FII Lajes Corporativas';
      
      if (rawCategory && !rawCategory.startsWith('STAR_')) return rawCategory;
      return type === 'stock' ? 'Ações Diversas' : `${market.fundLabel} Diversos`;
    }

    function calculateSmartWeights() {
      if (simState.items.length === 0) return;
      const series = simState.items.map(item => ({
        ...item, points: decodeSeries(item.type, item.ticker)
      }));
      const dates = simulationDates(series.map(asset => ({
        ...asset, points: asset.points.filter(point => validNumber(point.price) && point.price > 0)
      })));
      if (dates.length < 2) {
        rebalanceSimWeightsEqually();
        return;
      }
      const itemScores = series.map(item => {
        const latest = item.points.findLast(point => point.dateIndex <= dates[0]) || {};

        const scoreVal = validNumber(latest.score) ? latest.score : 5.0;
        let valuationFactor = 1.0;
        if (item.type === 'stock') {
          const graham = validNumber(latest.graham) ? latest.graham : null;
          const bazin = validNumber(latest.bazin) ? latest.bazin : null;
          const curPrice = latest.price;
          if (curPrice > 0 && graham && curPrice < graham && bazin && curPrice < bazin) valuationFactor = 1.35;
          else if (curPrice > 0 && ((graham && curPrice < graham) || (bazin && curPrice < bazin))) valuationFactor = 1.15;
        } else {
          const pvp = validNumber(latest.pvp) ? latest.pvp : 1;
          if (pvp < 1.0 && pvp > 0.6) valuationFactor = 1.0 + (1.0 - pvp) * 1.5;
        }

        const dyVal = validNumber(latest.dy) ? latest.dy : 0;
        const dyFactor = dyVal > 0 ? Math.min(1.4, Math.max(0.6, dyVal / 7.5)) : 0.6;

        const composite = scoreVal * valuationFactor * dyFactor;
        return { ticker: item.ticker, composite };
      });

      const totalComposite = itemScores.reduce((sum, s) => sum + s.composite, 0);
      if (totalComposite <= 0) { rebalanceSimWeightsEqually(); return; }

      const minW = simState.items.length > 1 ? 10 : 100;
      const maxW = simState.items.length > 1 ? 65 : 100;

      let clampedWeights = simState.items.map(item => {
        const match = itemScores.find(s => s.ticker === item.ticker);
        const rawW = Math.round((match.composite / totalComposite) * 100);
        return { ticker: item.ticker, weight: Math.max(minW, Math.min(maxW, rawW)) };
      });

      const clampedTotal = clampedWeights.reduce((s, w) => s + w.weight, 0);
      clampedWeights.forEach(w => { w.weight = Math.round((w.weight / clampedTotal) * 100); });

      const finalSum = clampedWeights.reduce((s, w) => s + w.weight, 0);
      if (finalSum !== 100 && clampedWeights.length > 0) clampedWeights[0].weight += (100 - finalSum);

      clampedWeights.forEach(cw => {
        const item = simState.items.find(i => i.ticker === cw.ticker);
        if (item) item.weight = cw.weight;
      });
    }

    function rebalanceSimWeights() {
      if (simState.smartAlloc) calculateSmartWeights();
      else rebalanceSimWeightsEqually();
    }

    function rebalanceSimWeightsEqually() {
      const n = simState.items.length;
      if (n === 0) return;
      const equalWeight = Math.floor(100 / n);
      let remainder = 100 - (equalWeight * n);
      simState.items.forEach((item, index) => {
        item.weight = equalWeight + (index === 0 ? remainder : 0);
      });
    }

    function calculateXIRR(cashflows) {
      const { date: end, amount: finalValue } = cashflows.at(-1);
      if (finalValue === 0) return -100;
      const deposits = cashflows.slice(0, -1).map(({ date, amount }) => ({
        years: (end - date) / (365 * 86400000), amount: -amount
      }));
      const futureValue = logRate => deposits.reduce(
        (sum, { years, amount }) => sum + amount * Math.exp(logRate * years), 0
      );
      let low = -1, high = 1;
      while (futureValue(low) > finalValue && low > -1024) low *= 2;
      while (futureValue(high) < finalValue && high < 1024) high *= 2;
      if (futureValue(low) > finalValue || futureValue(high) < finalValue) return null;
      for (let i = 0; i < 80; i++) {
        const mid = (low + high) / 2;
        if (futureValue(mid) < finalValue) low = mid;
        else high = mid;
      }
      const rate = Math.expm1((low + high) / 2) * 100;
      return validNumber(rate) ? rate : null;
    }

    function simulationDates(assetSeries) {
      if (assetSeries.some(asset => asset.points.length < 2)) return [];

      const firstCommonDate = Math.max(...assetSeries.map(asset => asset.points[0].dateIndex));
      const lastCommonDate = Math.min(...assetSeries.map(asset => asset.points.at(-1).dateIndex));
      const commonDates = [...new Set(assetSeries.flatMap(asset => asset.points.map(point => point.dateIndex)))]
        .filter(index => index >= firstCommonDate && index <= lastCommonDate)
        .sort((a, b) => a - b)
        .map(dateIndex => ({ dateIndex, date: data.dates[dateIndex] }));
      return filterPeriod(commonDates, simState.period).map(point => point.dateIndex);
    }

    function runSimBacktest() {
      cachedLastBacktestResult = null;
      if (simState.items.length === 0) return null;

      const totalWeight = simState.items.reduce((sum, item) => sum + item.weight, 0);
      const selected = totalWeight > 0 ? simState.items.filter(item => item.weight > 0) : simState.items;
      const assetSeries = selected.map(item => ({
        ...item,
        normalizedWeight: totalWeight > 0 ? item.weight / totalWeight : 1 / selected.length,
        points: decodeSeries(item.type, item.ticker).filter(point => validNumber(point.price) && point.price > 0)
      }));
      const validDateIndexes = simulationDates(assetSeries);
      if (validDateIndexes.length < 2) return null;
      const lastCommonDate = validDateIndexes.at(-1);

      const startDateStr = data.dates[validDateIndexes[0]];
      const endDateStr = data.dates[validDateIndexes.at(-1)];
      const calendarDays = Math.max(1, Math.round((new Date(endDateStr) - new Date(startDateStr)) / (86400000)));
      const tradingDays = validDateIndexes.length;

      const startDate = new Date(startDateStr);
      const dcaInterval = simState.dcaFreq === 'quarterly' ? 3 : 1;
      const nextDcaDate = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + dcaInterval, 5));
      const initialCapital = simState.initialCapital;
      const isIntegerMode = simState.shareMode === 'integer';
      const isNetTaxMode = simState.taxMode === 'net';

      function valuesAsOf(points) {
        let value = null;
        let index = 0;
        return new Map(validDateIndexes.map(dateIndex => {
          while (index < points.length && points[index].dateIndex <= dateIndex) {
            const price = points[index++].price;
            if (validNumber(price) && price >= 0) value = price;
          }
          return [dateIndex, value];
        }));
      }
      const priceLookups = new Map(assetSeries.map(asset => [asset.ticker, valuesAsOf(asset.points)]));
      const priceAt = (ticker, dateIndex) => priceLookups.get(ticker).get(dateIndex);

      // Posições dos ativos e caixa residual
      let portfolioCash = 0;
      const assetPositions = assetSeries.map(a => {
        const startPrice = priceAt(a.ticker, validDateIndexes[0]);
        const allocatedCapital = initialCapital * a.normalizedWeight;

        let initialShares = 0;
        let unallocatedCash = 0;
        if (isIntegerMode) {
          initialShares = Math.floor(allocatedCapital / startPrice);
          unallocatedCash = allocatedCapital - (initialShares * startPrice);
          portfolioCash += unallocatedCash;
        } else {
          initialShares = allocatedCapital / startPrice;
        }

        return {
          ticker: a.ticker,
          type: a.type,
          weightPct: a.normalizedWeight * 100,
          allocatedCapital,
          startPrice,
          endPrice: startPrice,
          shares: initialShares,
          initialShares,
          netPurchases: initialShares * startPrice,
          grossPurchases: initialShares * startPrice,
          totalDividends: 0,
          unallocatedCash,
          category: getHumanSector(a.ticker, a.points.at(-1)?.category, a.type)
        };
      });

      // Rastreamento de Fluxos de Caixa para XIRR e TWR
      const cashflows = [
        { date: new Date(startDateStr), amount: -initialCapital }
      ];
      let totalCapitalInvested = initialCapital;

      const rates = valuesAsOf(data.economy.map(([dateIndex, price]) => ({ dateIndex, price })));
      const benchmarkPrices = benchmark => {
        const [entry] = benchmark.tickers;
        const points = typeof entry === 'string'
          ? (data.benchmarks?.[entry] || []).map(([dateIndex, price]) => ({ dateIndex, price }))
          : decodeSeries(entry.type, entry.ticker).filter(point => point.price > 0);
        const prices = valuesAsOf(points);
        const lastDate = points.at(-1)?.dateIndex;
        if (!(prices.get(validDateIndexes[0]) > 0) || lastDate <= validDateIndexes[0]) return null;
        for (const dateIndex of validDateIndexes) {
          if (dateIndex > lastDate) prices.delete(dateIndex);
        }
        return prices;
      };
      const ibovPrices = benchmarkPrices(market.benchmarks.stock);
      const ifixPrices = benchmarkPrices(market.benchmarks.fund);
      const dividendHistory = asset => data.series[asset.type][asset.ticker].dividends;
      const dividendEvents = new Map(assetSeries.map(asset => [
        asset.ticker, dividendHistory(asset)?.events || []
      ]));
      const dividendsCovered = assetSeries.every(asset => {
        const coverage = dividendHistory(asset);
        return coverage?.from <= startDateStr && coverage?.to >= endDateStr;
      });
      const rateToFactor = rate => Math.exp(Math.log1p(rate / 100) / 252);

      let cdiValue = rates.get(validDateIndexes[0]) !== null ? initialCapital : null;
      let ibovValue = ibovPrices ? initialCapital : null;
      let ifixValue = ifixPrices ? initialCapital : null;
      let totalB3Costs = 0;
      let rebalanceCount = 0;
      const twrFactors = [];

      const portfolioTimeSeries = [];

      validDateIndexes.forEach((dateIdx, i) => {
        const dateStr = data.dates[dateIdx];
        const currentDateObj = new Date(dateStr);

        const previousDate = validDateIndexes[i - 1];
        const previousRate = rates.get(previousDate);
        const cashFactor = validNumber(previousRate) ? rateToFactor(previousRate) : 1;
        if (i > 0) {
          portfolioCash *= cashFactor;
          if (cdiValue !== null) cdiValue *= cashFactor;
          if (ibovValue !== null) {
            ibovValue = ibovPrices.has(dateIdx) ? ibovValue * ibovPrices.get(dateIdx) / ibovPrices.get(previousDate) : null;
          }
          if (ifixValue !== null) {
            ifixValue = ifixPrices.has(dateIdx) ? ifixValue * ifixPrices.get(dateIdx) / ifixPrices.get(previousDate) : null;
          }
        }

        // Use the shares held before the ex-date session.
        if (i > 0) assetPositions.forEach(pos => {
          const amount = dividendEvents.get(pos.ticker).reduce((sum, [index, value]) =>
            index > data.dates[previousDate] && index <= dateStr ? sum + value : sum, 0);
          if (!(amount > 0)) return;
          const price = priceAt(pos.ticker, dateIdx);
          const net = pos.shares * amount * (isNetTaxMode ? 1 - market.dividendTax : 1);
          pos.totalDividends += net;
          const units = simState.reinvest ? (isIntegerMode ? Math.floor(net / price) : net / price) : 0;
          pos.shares += units;
          pos.netPurchases += units * price;
          pos.grossPurchases += units * price;
          portfolioCash += net - units * price;
        });

        // DCA (Aporte Recorrente)
        let dcaAddedToday = 0;
        if (simState.dcaCapital > 0 && simState.dcaFreq !== 'none' && currentDateObj >= nextDcaDate) {
          const yearsElapsed = (currentDateObj - startDate) / (365 * 86400000);
          let adjustedDca = 0;
          while (currentDateObj >= nextDcaDate) {
            adjustedDca += simState.dcaCapital * Math.pow(1 + simState.dcaInflation / 100, yearsElapsed);
            nextDcaDate.setUTCMonth(nextDcaDate.getUTCMonth() + dcaInterval);
          }
          dcaAddedToday = adjustedDca;
          totalCapitalInvested += dcaAddedToday;
          cashflows.push({ date: currentDateObj, amount: -dcaAddedToday });

          if (cdiValue !== null) cdiValue += dcaAddedToday;
          if (ibovValue !== null) ibovValue += dcaAddedToday;
          if (ifixValue !== null) ifixValue += dcaAddedToday;
          assetPositions.forEach(pos => {
            const price = priceAt(pos.ticker, dateIdx);
            const capital = dcaAddedToday * pos.weightPct / 100;
            const units = isIntegerMode ? Math.floor(capital / price) : capital / price;
            pos.shares += units;
            pos.netPurchases += units * price;
            pos.grossPurchases += units * price;
            portfolioCash += capital - units * price;
          });
        }

        // Rebalanceamento periódico ou por desvio > 5 p.p.
        let shouldRebalance = false;
        if (simState.rebalanceStrategy === 'monthly' && i > 0 && i % 21 === 0) shouldRebalance = true;
        else if (simState.rebalanceStrategy === 'quarterly' && i > 0 && i % 63 === 0) shouldRebalance = true;
        else if (simState.rebalanceStrategy === 'annual' && i > 0 && i % 252 === 0) shouldRebalance = true;
        else if (simState.rebalanceStrategy === 'deviation' && i > 0) {
          let currentTotalVal = portfolioCash;
          assetPositions.forEach(pos => {
            const price = priceAt(pos.ticker, dateIdx);
            currentTotalVal += pos.shares * price;
          });

          const hasDeviation = assetPositions.some(pos => {
            const price = priceAt(pos.ticker, dateIdx);
            const currentWeightPct = (pos.shares * price / currentTotalVal) * 100;
            return Math.abs(currentWeightPct - pos.weightPct) > 5;
          });
          if (hasDeviation) shouldRebalance = true;
        }

        if (shouldRebalance) {
          rebalanceCount++;
          let totalValToRebalance = portfolioCash;
          assetPositions.forEach(pos => {
            const price = priceAt(pos.ticker, dateIdx);
            totalValToRebalance += pos.shares * price;
          });

          const turnover = assetPositions.reduce((sum, pos) => {
            const price = priceAt(pos.ticker, dateIdx);
            return sum + Math.abs(totalValToRebalance * pos.weightPct / 100 - pos.shares * price);
          }, 0);
          const fee = isNetTaxMode ? turnover * market.tradingCost : 0;
          const available = totalValToRebalance - fee;
          totalB3Costs += fee;
          portfolioCash = available;
          assetPositions.forEach(pos => {
            const price = priceAt(pos.ticker, dateIdx);
            const units = available * pos.weightPct / (100 * price);
            const nextShares = isIntegerMode ? Math.floor(units) : units;
            const trade = (nextShares - pos.shares) * price;
            pos.netPurchases += trade;
            pos.grossPurchases += Math.max(0, trade);
            pos.shares = nextShares;
            portfolioCash -= nextShares * price;
          });
        }

        // Avaliação de Patrimônio no Pregão
        let totalValAtDate = portfolioCash;
        assetPositions.forEach(pos => {
          const priceAtDate = priceAt(pos.ticker, dateIdx);
          pos.endPrice = priceAtDate;
          totalValAtDate += pos.shares * priceAtDate;
        });

        // Contributions are invested at the close, after the session return.
        if (i > 0) {
          const prevVal = portfolioTimeSeries[i - 1].portfolioValue;
          twrFactors.push((totalValAtDate - dcaAddedToday) / prevVal);
        }

        const totalReturn = value => value === null ? null : percentChange(totalCapitalInvested, value);
        portfolioTimeSeries.push({
          dateIndex: dateIdx,
          date: dateStr,
          portfolioValue: totalValAtDate,
          portfolioReturnPct: totalReturn(totalValAtDate),
          cdiValue,
          cdiReturnPct: totalReturn(cdiValue),
          ibovValue,
          ibovReturnPct: totalReturn(ibovValue),
          ifixValue,
          ifixReturnPct: totalReturn(ifixValue),
          accumDividends: assetPositions.reduce((sum, p) => sum + p.totalDividends, 0)
        });
      });

      const finalPortfolioVal = portfolioTimeSeries.at(-1).portfolioValue;
      const finalCdiVal = portfolioTimeSeries.at(-1).cdiValue;
      const totalDividends = assetPositions.reduce((sum, a) => sum + a.totalDividends, 0);

      cashflows.push({ date: new Date(endDateStr), amount: finalPortfolioVal });
      const xirrPct = calculateXIRR(cashflows);
      const twrPct = (twrFactors.reduce((prod, f) => prod * f, 1) - 1) * 100;

      // Retorno Composto Anualizado (CAGR)
      const cagr = (Math.pow(1 + twrPct / 100, 365 / calendarDays) - 1) * 100;

      // Métricas de Risco Quantitativo
      const dailyReturns = twrFactors.map(factor => factor - 1);
      const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
      const annualScale = Math.sqrt(252) * 100;
      const sampleDeviation = values => {
        const average = mean(values);
        const sumSquares = values.reduce((sum, value) => sum + (value - average) ** 2, 0);
        return values.length > 1 ? Math.sqrt(sumSquares / (values.length - 1)) : null;
      };
      const deviation = sampleDeviation(dailyReturns);
      const volatilityAnnualized = deviation === null ? null : deviation * annualScale;
      const downsideDeviation = Math.sqrt(mean(dailyReturns.map(value => Math.min(0, value) ** 2))) * annualScale;

      let unitValue = 1, maxPeak = 1, maxDrawdown = 0;
      let currentPeakDate = startDateStr, peakDate = startDateStr, troughDate = startDateStr;
      twrFactors.forEach((factor, i) => {
        unitValue *= factor;
        const date = portfolioTimeSeries[i + 1].date;
        if (unitValue > maxPeak) {
          maxPeak = unitValue;
          currentPeakDate = date;
        }
        const drawdown = (1 - unitValue / maxPeak) * 100;
        if (drawdown > maxDrawdown) {
          maxDrawdown = drawdown;
          peakDate = currentPeakDate;
          troughDate = date;
        }
      });

      const { portfolioReturnPct, cdiReturnPct } = portfolioTimeSeries.at(-1);
      const excessReturnVsCdi = cdiReturnPct === null ? null : portfolioReturnPct - cdiReturnPct;
      const excessDaily = dailyReturns.map((value, index) => {
        const rate = rates.get(validDateIndexes[index]);
        return validNumber(rate) ? value - (rateToFactor(rate) - 1) : null;
      });
      const allRatesKnown = excessDaily.every(validNumber);
      const excessDeviation = allRatesKnown ? sampleDeviation(excessDaily) : null;
      const sharpeRatio = excessDeviation > 0 ? mean(excessDaily) * Math.sqrt(252) / excessDeviation : null;
      const targetDownside = allRatesKnown ? Math.sqrt(mean(excessDaily.map(value => Math.min(0, value) ** 2))) : null;
      const sortinoRatio = targetDownside > 0 ? mean(excessDaily) * Math.sqrt(252) / targetDownside : null;
      const calmarRatio = maxDrawdown > 0 ? cagr / maxDrawdown : null;

      // Atribuição de Performance dos Ativos
      const assetStats = assetPositions.map(pos => {
        const finalAssetValue = pos.shares * pos.endPrice;
        const capitalGain = finalAssetValue - pos.netPurchases;
        const netContribPp = (capitalGain + pos.totalDividends) / totalCapitalInvested * 100;

        return {
          ...pos,
          finalAssetValue,
          capitalGain,
          netContribPp,
          assetReturn: pos.grossPurchases > 0 ? (capitalGain + pos.totalDividends) / pos.grossPurchases * 100 : null
        };
      });

      // Herfindahl-Hirschman Index (HHI)
      const hhi = assetStats.reduce((sum, a) => sum + Math.pow(a.weightPct / 100, 2), 0);
      const nEffective = hhi > 0 ? 1 / hhi : assetStats.length;

      // Align returns by both session endpoints.
      const sessionReturns = new Map(assetSeries.map(asset => {
        const points = asset.points.filter(point => point.dateIndex >= validDateIndexes[0] && point.dateIndex <= lastCommonDate);
        return [asset.ticker, new Map(points.slice(1).map((point, index) => [
          points[index].dateIndex + ':' + point.dateIndex, point.price / points[index].price - 1
        ]))];
      }));
      const correlationMatrix = assetStats.map(a1 => ({
        ticker: a1.ticker,
        row: assetStats.map(a2 => {
          if (a1.ticker === a2.ticker) return 1;
          const right = sessionReturns.get(a2.ticker);
          const pairs = [...sessionReturns.get(a1.ticker)].filter(([key]) => right.has(key))
            .map(([key, value]) => [value, right.get(key)]);
          if (pairs.length < 2) return null;
          const leftMean = mean(pairs.map(([value]) => value));
          const rightMean = mean(pairs.map(([, value]) => value));
          let covariance = 0, varianceLeft = 0, varianceRight = 0;
          pairs.forEach(([left, right]) => {
            covariance += (left - leftMean) * (right - rightMean);
            varianceLeft += (left - leftMean) ** 2;
            varianceRight += (right - rightMean) ** 2;
          });
          return varianceLeft > 0 && varianceRight > 0
            ? covariance / Math.sqrt(varianceLeft * varianceRight) : null;
        })
      }));

      const result = {
        initialCapital,
        totalCapitalInvested,
        calendarDays,
        tradingDays,
        startDate: startDateStr,
        endDate: endDateStr,
        period: simState.period,
        reinvest: simState.reinvest,
        smartAlloc: simState.smartAlloc,
        shareMode: simState.shareMode,
        taxMode: simState.taxMode,
        rebalanceStrategy: simState.rebalanceStrategy,
        rebalanceCount,
        totalB3Costs,
        finalPortfolioVal,
        finalCdiVal,
        totalDividends,
        dividendsCovered,
        portfolioReturnPct,
        cdiReturnPct,
        excessReturnVsCdi,
        twrPct,
        xirrPct,
        cagr,
        volatilityAnnualized,
        downsideDeviation,
        sharpeRatio,
        sortinoRatio,
        calmarRatio,
        maxDrawdown,
        peakDate,
        troughDate,
        hhi,
        nEffective,
        assetStats,
        portfolioTimeSeries,
        correlationMatrix
      };

      cachedLastBacktestResult = result;
      return result;
    }

    function updateSimulator() {
      const res = runSimBacktest();
      renderSimTable();
      if (!res) {
        $('#simKpiGrid').innerHTML = '<div class="stat-card">Sem dados suficientes para simulação no período selecionado.</div>';
        $('#simExecBar').hidden = true;
        $('#simChartLegend').innerHTML = '';
        $('#simCorrelationTableWrap').innerHTML = '';
        $('#simHhiBadgeWrap').innerHTML = '';
        $('#simMainChart').innerHTML = '';
        $('#simInsightsSection').innerHTML = '';
        return;
      }
      $('#simExecBar').hidden = false;
      renderSimExecSummary(res);
      renderSimKPIs(res);
      renderSimCorrelationMatrix(res);
      renderSimChart(res);
      renderSimInsights(res);
    }

    function renderSimExecSummary(res) {
      $('#simExecPeriodLabel').textContent = `${escapeHTML(res.startDate)} a ${escapeHTML(res.endDate)} (${res.calendarDays}d / ${res.tradingDays} pregões)`;
      $('#simExecCapitalLabel').textContent = `${CUR} ${res.totalCapitalInvested.toFixed(2)}`;
      $('#simExecFinalValLabel').textContent = `${CUR} ${res.finalPortfolioVal.toFixed(2)}`;
      $('#simExecReturnLabel').textContent = `${signed(res.portfolioReturnPct)} (TWR: ${signed(res.twrPct)} | XIRR: ${signed(res.xirrPct)})`;
    }

    function renderSimTable() {
      const tbody = $('#simAssetsTbody');
      const res = cachedLastBacktestResult;

      const totalWeightSum = simState.items.reduce((s, i) => s + (i.weight || 0), 0);
      const weightLabel = $('#simTotalWeightLabel');
      const alertBox = $('#simWeightAlert');

      if (totalWeightSum !== 100) {
        weightLabel.style.color = 'var(--negative)';
        weightLabel.textContent = `${totalWeightSum}% ⚠️`;
        alertBox.textContent = `Alerta: Os pesos somam ${totalWeightSum}%. Rebalanceie para 100% ou ative a Alocação Inteligente.`;
        alertBox.style.color = 'var(--negative)';
      } else {
        weightLabel.style.color = 'var(--ink)';
        weightLabel.textContent = '100%';
        alertBox.textContent = 'Ajuste os pesos % para somar exatamente 100%.';
        alertBox.style.color = 'var(--muted)';
      }

      tbody.innerHTML = simState.items.map(item => {
        const stat = res?.assetStats.find(a => a.ticker === item.ticker);
        return `
          <tr>
            <td><strong>${escapeHTML(item.ticker)}</strong></td>
            <td><span class="news-tag ${item.type === 'stock' ? 'mercado' : 'proventos'}">${escapeHTML(stat ? stat.category : (item.type === 'stock' ? 'Ação' : market.fundShort))}</span></td>
            <td class="center"><span class="sim-weight-cell"><input type="number" class="sim-weight-input" data-ticker="${escapeHTML(item.ticker)}" value="${Math.round(item.weight)}" min="0" max="100">%</span></td>
            <td class="num">${CUR} ${stat ? stat.allocatedCapital.toFixed(2) : '—'}</td>
            <td class="num">${stat ? (simState.shareMode === 'integer' ? stat.shares.toFixed(0) : stat.shares.toFixed(2)) : '—'}</td>
            <td class="num" style="color: var(--positive); font-weight: 750;">${CUR} ${stat ? stat.totalDividends.toFixed(2) : '—'}</td>
            <td class="num ${stat && stat.capitalGain >= 0 ? 'positive' : 'negative'}">${CUR} ${stat ? stat.capitalGain.toFixed(2) : '—'}</td>
            <td class="num" style="font-weight: 750;">${stat ? signed(stat.netContribPp) : '—'} p.p.</td>
            <td class="num" style="font-weight: 850;">${CUR} ${stat ? stat.finalAssetValue.toFixed(2) : '—'}</td>
            <td class="center"><button type="button" class="sim-remove-btn" data-ticker="${escapeHTML(item.ticker)}">✕</button></td>
          </tr>
        `;
      }).join('');

      if (res) {
        $('#simTotalAllocatedLabel').textContent = `${CUR} ${res.totalCapitalInvested.toFixed(2)}`;
        $('#simTotalDividendsLabel').textContent = `${CUR} ${res.totalDividends.toFixed(2)}`;
        const totalCapGain = res.assetStats.reduce((s, a) => s + a.capitalGain, 0);
        $('#simTotalCapGainLabel').textContent = `${CUR} ${totalCapGain.toFixed(2)}`;
        $('#simTotalFinalValLabel').textContent = `${CUR} ${res.finalPortfolioVal.toFixed(2)}`;
      }

      tbody.querySelectorAll('.sim-weight-input').forEach(input => {
        input.addEventListener('change', (e) => {
          const ticker = e.target.dataset.ticker;
          const val = Math.max(0, Math.min(100, parseFloat(e.target.value) || 0));
          const item = simState.items.find(i => i.ticker === ticker);
          if (item) {
            item.weight = val;
            updateSimulator();
          }
        });
      });

      tbody.querySelectorAll('.sim-remove-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          removeAssetFromSimulator(e.target.dataset.ticker);
        });
      });
    }

    function simMetric(value, digits = 2) {
      return validNumber(value) ? value.toFixed(digits) : 'N/D';
    }

    function simMoney(value) {
      return validNumber(value) ? CUR + ' ' + value.toFixed(2) : 'N/D';
    }

    function renderSimKPIs(res) {
      const grid = $('#simKpiGrid');
      const excessClass = res.excessReturnVsCdi === null ? '' : res.excessReturnVsCdi >= 0 ? 'positive' : 'negative';

      grid.innerHTML = `
        <article class="stat-card sim-kpi-card">
          <span class="stat-label">Patrimônio Líquido Final</span>
          <strong class="stat-value" style="color: var(--accent);">${CUR} ${res.finalPortfolioVal.toFixed(2)}</strong>
          <span class="stat-detail">Aportado: ${CUR} ${res.totalCapitalInvested.toFixed(2)} | Retorno: ${signed(res.portfolioReturnPct)}</span>
        </article>

        <article class="stat-card sim-kpi-card">
          <span class="stat-label">Retorno TWR vs XIRR</span>
          <strong class="stat-value" style="color: var(--positive);">${signed(res.twrPct)}</strong>
          <span class="stat-detail">XIRR anualizado: <strong>${signed(res.xirrPct)}</strong></span>
        </article>

        <article class="stat-card sim-kpi-card">
          <span class="stat-label">Excesso vs ${market.cashLabel} (Ex-Post)</span>
          <strong class="stat-value ${excessClass}">${signed(res.excessReturnVsCdi, ' p.p.')}</strong>
          <span class="stat-detail">${market.cashLabel} no período: ${signed(res.cdiReturnPct)} (${simMoney(res.finalCdiVal)})</span>
        </article>

        <article class="stat-card sim-kpi-card">
          <span class="stat-label">CAGR (Retorno Anualizado)</span>
          <strong class="stat-value" style="color: var(--ink);">${signed(res.cagr)}</strong>
          <span class="stat-detail">Taxa composta equivalente anual</span>
        </article>

        <article class="stat-card sim-kpi-card">
          <span class="stat-label">Volatilidade & Sortino</span>
          <strong class="stat-value" style="color: var(--ink);">${validNumber(res.volatilityAnnualized) ? simMetric(res.volatilityAnnualized) + '%' : 'N/D'}</strong>
          <span class="stat-detail">Sortino Ratio: <strong>${simMetric(res.sortinoRatio)}</strong> (Quedas: ${res.downsideDeviation.toFixed(2)}%)</span>
        </article>

        <article class="stat-card sim-kpi-card">
          <span class="stat-label">Índice Sharpe & Calmar</span>
          <strong class="stat-value ${res.sharpeRatio >= 0 ? 'positive' : 'negative'}">${simMetric(res.sharpeRatio)}</strong>
          <span class="stat-detail">Calmar: <strong>${simMetric(res.calmarRatio)}</strong> (CAGR / MDD)</span>
        </article>

        <article class="stat-card sim-kpi-card">
          <span class="stat-label">Max Drawdown</span>
          <strong class="stat-value negative">-${res.maxDrawdown.toFixed(2)}%</strong>
          <span class="stat-detail">Pico: ${escapeHTML(res.peakDate)} | Fundo: ${escapeHTML(res.troughDate)}</span>
        </article>

        <article class="stat-card sim-kpi-card">
          <span class="stat-label">Proventos registrados</span>
          <strong class="stat-value" style="color: var(--positive);">${CUR} ${res.totalDividends.toFixed(2)}</strong>
          <span class="stat-detail">${!res.dividendsCovered ? 'Cobertura parcial ou indisponível' : res.reinvest ? 'Reinvestidos na data ex' : 'Creditados no caixa na data ex'}</span>
        </article>

        <article class="stat-card sim-kpi-card">
          <span class="stat-label">Custos & Rebalanceamento</span>
          <strong class="stat-value" style="color: var(--muted);">${CUR} ${res.totalB3Costs.toFixed(2)}</strong>
          <span class="stat-detail">${res.rebalanceCount} rebalanceamentos (${res.taxMode === 'net' ? 'Custos de negociação estimados' : 'Bruto Teórico'})</span>
        </article>
      `;
    }

    function renderSimCorrelationMatrix(res) {
      const wrap = $('#simCorrelationTableWrap');
      const badgeWrap = $('#simHhiBadgeWrap');
      if (!wrap || !res.correlationMatrix || res.correlationMatrix.length === 0) return;

      badgeWrap.innerHTML = `
        <span class="news-tag ${res.nEffective >= 2 ? 'mercado' : 'proventos'}" style="font-size:0.82rem; padding: 4px 10px;">
          HHI: ${res.hhi.toFixed(3)} | N_efetivo: ${res.nEffective.toFixed(2)} posições
        </span>
      `;

      const matrixHtml = `
        <table class="sim-table">
          <thead>
            <tr>
              <th>Ativo</th>
              ${res.correlationMatrix.map(m => `<th class="center">${escapeHTML(m.ticker)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${res.correlationMatrix.map(m => `
              <tr>
                <td><strong>${escapeHTML(m.ticker)}</strong></td>
                ${m.row.map(val => {
                  const isDiag = val === 1.0;
                  const isHigh = val > 0.70 && !isDiag;
                  const isLow = validNumber(val) && val < 0.30;
                  const bg = isDiag ? 'var(--surface-alt)' : isHigh ? 'rgba(231, 76, 60, 0.15)' : isLow ? 'rgba(46, 204, 113, 0.15)' : 'transparent';
                  const color = isHigh ? 'var(--negative)' : isLow ? 'var(--positive)' : 'var(--ink)';
                  return `<td class="center" style="background:${bg}; color:${color}; font-weight:750;">${simMetric(val)}</td>`;
                }).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
      wrap.innerHTML = matrixHtml;
    }

    function renderSimChart(res) {
      const container = $('#simMainChart');
      const series = res.portfolioTimeSeries;
      if (!series || series.length < 2) {
        container.innerHTML = '<div class="chart-empty">Dados insuficientes para renderizar a curva da carteira.</div>';
        return;
      }

      const isNormalized = simState.scaleMode === 'normalized';

      const showCdi = $('#simBmCdi')?.checked ?? true;
      const showIbov = $('#simBmIbov')?.checked ?? true;
      const showIfix = $('#simBmIfix')?.checked ?? true;
      const showDivs = $('#simBmDivs')?.checked ?? true;

      const W = 900, H = 300, P = { l: 65, r: 20, t: 18, b: 38 };
      const dateMin = Math.min(...series.map(s => s.dateIndex));
      const dateMax = Math.max(...series.map(s => s.dateIndex));

      const getVal = (point, key) => {
        if (!isNormalized) return point[key];
        return point[key.replace('Value', 'ReturnPct')];
      };

      const activeVals = series.flatMap(s => [
        getVal(s, 'portfolioValue'),
        showCdi ? getVal(s, 'cdiValue') : null,
        showIbov ? getVal(s, 'ibovValue') : null,
        showIfix ? getVal(s, 'ifixValue') : null
      ].filter(validNumber));

      let min = Math.min(...activeVals), max = Math.max(...activeVals);
      if (min === max) { min -= 10; max += 10; }
      const pad = (max - min) * 0.1;
      min -= pad; max += pad;

      const x = dateIndex => P.l + ((dateIndex - dateMin) / Math.max(1, dateMax - dateMin)) * (W - P.l - P.r);
      const y = val => P.t + ((max - val) / (max - min)) * (H - P.t - P.b);

      const valuePath = key => series.filter(point => validNumber(getVal(point, key)))
        .map((point, index) => (index === 0 ? 'M' : 'L') + x(point.dateIndex).toFixed(1) + ',' + y(getVal(point, key)).toFixed(1))
        .join(' ');
      const pathPort = valuePath('portfolioValue');
      const pathCdi = showCdi ? valuePath('cdiValue') : '';
      const pathIbov = showIbov ? valuePath('ibovValue') : '';
      const pathIfix = showIfix ? valuePath('ifixValue') : '';

      const maxDiv = Math.max(...series.map(s => s.accumDividends), 1);
      const yDiv = val => H - P.b - (val / maxDiv) * (H - P.t - P.b - 60);
      const pathDivs = showDivs ? series.map((s, i) => `${i === 0 ? 'M' : 'L'}${x(s.dateIndex).toFixed(1)},${yDiv(s.accumDividends).toFixed(1)}`).join(' ') : '';

      $('#simChartLegend').innerHTML = `
        <span class="legend-item"><i class="legend-dot"></i><span>Carteira: <strong>${isNormalized ? signed(res.portfolioReturnPct) : `${CUR} ${res.finalPortfolioVal.toFixed(2)}`}</strong></span></span>
        ${showCdi ? `<span class="legend-item"><i class="legend-dot secondary"></i><span>${market.cashLabel}: <strong>${isNormalized ? signed(res.cdiReturnPct) : simMoney(res.finalCdiVal)}</strong></span></span>` : ''}
        ${showIbov ? `<span class="legend-item"><i class="legend-dot ibov"></i><span>${market.benchmarks.stock.label}: <strong>${signed(series.at(-1)?.ibovReturnPct)}</strong></span></span>` : ''}
        ${showIfix ? `<span class="legend-item"><i class="legend-dot ifix"></i><span>${market.benchmarks.fund.label}: <strong>${signed(series.at(-1)?.ifixReturnPct)}</strong></span></span>` : ''}
      `;

      const ticks = Array.from({ length: 5 }, (_, index) => min + ((max - min) * index / 4));
      const dateTicks = Array.from({ length: 4 }, (_, index) => Math.round(dateMin + ((dateMax - dateMin) * index / 3)));

      container.innerHTML = `
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true" id="simSvgChart">
          ${ticks.map(value => `<line class="chart-grid" x1="${P.l}" x2="${W - P.r}" y1="${y(value)}" y2="${y(value)}"/><text class="chart-axis-label" x="${P.l - 8}" y="${y(value) + 4}" text-anchor="end">${isNormalized ? signed(value) : `${CUR} ${Math.round(value)}`}</text>`).join('')}
          ${dateTicks.map(index => {
            const d = data.dates[index];
            if (!d) return '';
            return `<text class="chart-axis-label" x="${x(index)}" y="${H - 10}" text-anchor="middle">${escapeHTML(d.slice(5).replace('-', '/'))}</text>`;
          }).join('')}
          ${showDivs ? `<path class="chart-line divs" d="${pathDivs}" stroke-dasharray="4 3"/>` : ''}
          ${showIbov ? `<path class="chart-line ibov" d="${pathIbov}"/>` : ''}
          ${showIfix ? `<path class="chart-line ifix" d="${pathIfix}"/>` : ''}
          ${showCdi ? `<path class="chart-line secondary" d="${pathCdi}"/>` : ''}
          <path class="chart-line" d="${pathPort}"/>
        </svg>
      `;

      const svg = $('#simSvgChart');
      const tooltip = $('#simChartTooltip');

      if (svg && tooltip) {
        const handleMove = (e) => {
          const rect = svg.getBoundingClientRect();
          const clientX = e.touches ? e.touches[0].clientX : e.clientX;
          const relativeX = clientX - rect.left;
          const ratio = relativeX / rect.width;
          if (ratio < 0 || ratio > 1) return;

          const dataIdx = Math.round(ratio * (series.length - 1));
          const point = series[dataIdx];
          if (!point) return;

          tooltip.hidden = false;
          tooltip.style.left = `${Math.min(rect.width - 180, Math.max(10, relativeX - 90))}px`;
          tooltip.style.top = `15px`;
          tooltip.innerHTML = `
            <strong>${escapeHTML(point.date)}</strong><br>
            Carteira: <strong>${CUR} ${point.portfolioValue.toFixed(2)} (${signed(point.portfolioReturnPct)})</strong><br>
            ${showCdi ? `${market.cashLabel}: ${simMoney(point.cdiValue)} (${signed(point.cdiReturnPct)})<br>` : ''}
            ${showIbov ? `${market.benchmarks.stock.label}: ${signed(point.ibovReturnPct)}<br>` : ''}
            ${showIfix ? `${market.benchmarks.fund.label}: ${signed(point.ifixReturnPct)}<br>` : ''}
            ${showDivs ? `Proventos: ${CUR} ${point.accumDividends.toFixed(2)}` : ''}
          `;
        };

        svg.addEventListener('mousemove', handleMove);
        svg.addEventListener('mouseleave', () => { if (tooltip) tooltip.hidden = true; });
      }
    }

    function renderSimInsights(res) {
      const card = $('#simInsightsSection');
      const insights = [];

      // 1. Bola de Neve / Compounding Check
      const cheapestAsset = res.assetStats.reduce((best, a) => (!best || a.endPrice < best.endPrice) ? a : best, null);
      if (cheapestAsset && res.dividendsCovered) {
        const canBuyUnits = Math.floor(res.totalDividends / cheapestAsset.endPrice);
        if (canBuyUnits >= 1) {
          insights.push({
            type: 'success',
            title: '🎉 Ponto de Inflexão Atingido (Bola de Neve)',
            text: `Os proventos acumulados no período (${CUR} ${res.totalDividends.toFixed(2)}) foram suficientes para comprar <strong>${canBuyUnits} cota(s) de ${cheapestAsset.ticker}</strong> no fechamento.`
          });
        } else {
          const needed = cheapestAsset.endPrice - res.totalDividends;
          insights.push({
            type: 'info',
            title: '⏳ Progresso da Bola de Neve',
            text: `Seus proventos cobriram ${CUR} ${res.totalDividends.toFixed(2)}. Faltam <strong>${CUR} ${needed.toFixed(2)}</strong> em proventos para comprar 1 cota de ${cheapestAsset.ticker}.`
          });
        }
      }

      // 2. Análise de Risco Setorial Real
      const sectorMap = {};
      res.assetStats.forEach(a => {
        const sec = a.category;
        if (!sectorMap[sec]) sectorMap[sec] = { weight: 0, tickers: [] };
        sectorMap[sec].weight += a.weightPct;
        sectorMap[sec].tickers.push(a.ticker);
      });

      const highSector = Object.entries(sectorMap).find(([sec, val]) => val.weight > 35);
      if (highSector) {
        insights.push({
          type: 'warning',
          title: `⚠️ Concentração Setorial / Fatoral Elevada (${highSector[0]})`,
          text: `A carteira possui <strong>${highSector[1].weight.toFixed(0)}% de exposição ao setor ${highSector[0]}</strong> (${highSector[1].tickers.join(', ')}). No período analisado, a volatilidade situou-se em ${validNumber(res.volatilityAnnualized) ? simMetric(res.volatilityAnnualized) + '%' : 'N/D'} com Max Drawdown de ${res.maxDrawdown.toFixed(2)}%.`
        });
      } else {
        insights.push({
          type: 'success',
          title: '✅ Diversificação Setorial Equilibrada',
          text: 'Nenhum setor da carteira ultrapassa 35% do patrimônio investido.'
        });
      }

      // 3. Destacar Ativo Estrela vs Arrasto
      const measuredAssets = res.assetStats.filter(asset => validNumber(asset.assetReturn));
      if (measuredAssets.length > 1) {
        const star = measuredAssets.reduce((best, a) => a.assetReturn > best.assetReturn ? a : best, measuredAssets[0]);
        const drag = measuredAssets.reduce((worst, a) => a.assetReturn < worst.assetReturn ? a : worst, measuredAssets[0]);

        if (star && drag && star.ticker !== drag.ticker) {
          insights.push({
            type: 'info',
            title: '🏆 Custo de Oportunidade (Destaques da Carteira)',
            text: `O melhor ativo no período foi <strong>${star.ticker} (${signed(star.assetReturn)})</strong>. O maior arrasto de rentabilidade foi de <strong>${drag.ticker} (${signed(drag.assetReturn)})</strong>.`
          });
        }
      }

    card.innerHTML = `
      <h3 class="sim-insights-title">⚡ Diagnósticos Automatizados & Insights Quantitativos</h3>
      ${insights.map(item => `
        <article class="sim-insight-card ${item.type}">
          <strong>${item.title}</strong>
          <div>${item.text}</div>
        </article>
      `).join('')}
    `;
  }

  function downloadSimCsv() {
    const res = cachedLastBacktestResult;
    if (!res) { showToast('Nenhum resultado de simulação disponível.'); return; }

    const lines = [];
    lines.push(`SIMULADOR DE CARTEIRA ${market.title} - RELATORIO COMPLETO`);
    lines.push(`Data de Geracao;${new Date().toLocaleString('pt-BR')}`);
    lines.push(`Periodo;${res.startDate} ate ${res.endDate}`);
    lines.push(`Aporte Inicial;${CUR} ${res.initialCapital.toFixed(2)}`);
    lines.push(`Modo de Cotas;${res.shareMode === 'integer' ? 'Realista (Cotas Inteiras)' : 'Teorico (Fracao)'}`);
    lines.push(`Reinvestimento;${res.reinvest ? 'Sim (Bola de Neve)' : 'Nao (Caixa)'}`);
    lines.push(`Otimizacao Quantitativa;${res.smartAlloc ? 'Ativada' : 'Desativada'}`);
    lines.push('');
    lines.push('METRICAS DE DESEMPENHO E RISCO');
    lines.push(`Patrimonio Final;${CUR} ${res.finalPortfolioVal.toFixed(2)}`);
    lines.push(`Retorno Acumulado;${res.portfolioReturnPct.toFixed(2)}%`);
    lines.push(`Proventos registrados;${simMoney(res.totalDividends)}`);
    lines.push(`Cobertura de proventos;${res.dividendsCovered ? 'Completa' : 'Parcial ou indisponível'}`);
    lines.push(`TWR;${signed(res.twrPct)}`);
    lines.push(`XIRR anualizado;${signed(res.xirrPct)}`);
    lines.push(`Benchmark ${market.cashLabel};${simMoney(res.finalCdiVal)} (${signed(res.cdiReturnPct)})`);
    lines.push(`Excesso vs ${market.cashLabel};${signed(res.excessReturnVsCdi, ' p.p.')}`);
    lines.push(`Volatilidade Anualizada;${validNumber(res.volatilityAnnualized) ? simMetric(res.volatilityAnnualized) + '%' : 'N/D'}`);
    lines.push(`Indice de Sharpe;${simMetric(res.sharpeRatio)}`);
    lines.push(`Max Drawdown;-${res.maxDrawdown.toFixed(2)}%`);
    lines.push('');
    lines.push('COMPOSICAO DA CARTEIRA E PERFORMANCE INDIVIDUAL');
    lines.push(`Ticker;Classe;Peso (%);Aporte Inicial (${CUR});Cotas Iniciais;Preco Inicio (${CUR});Preco Atual (${CUR});Proventos (${CUR});Valor Final (${CUR});Retorno (%)`);
    res.assetStats.forEach(a => {
      lines.push(`${a.ticker};${a.type === 'stock' ? 'Acao' : market.fundShort};${a.weightPct.toFixed(2)};${a.allocatedCapital.toFixed(2)};${a.initialShares.toFixed(2)};${a.startPrice.toFixed(2)};${a.endPrice.toFixed(2)};${a.totalDividends.toFixed(2)};${a.finalAssetValue.toFixed(2)};${signed(a.assetReturn)}`);
    });
    lines.push('');
    lines.push('EVOLUCAO DIARIA DA CARTEIRA E BENCHMARKS');
    lines.push(`Data;Carteira (${CUR});Retorno Carteira (%);${market.cashLabel} (${CUR});Retorno ${market.cashLabel} (%);${market.benchmarks.stock.label} (${CUR});${market.benchmarks.fund.label} (${CUR})`);
    res.portfolioTimeSeries.forEach(s => {
      lines.push(`${s.date};${s.portfolioValue.toFixed(2)};${s.portfolioReturnPct.toFixed(2)};${simMetric(s.cdiValue)};${simMetric(s.cdiReturnPct)};${simMetric(s.ibovValue)};${simMetric(s.ifixValue)}`);
    });

    const csvString = '\uFEFF' + lines.join('\n');
    const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'simulacao-' + market.id.toLowerCase() + '-' + res.endDate + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
    showToast('Planilha completa exportada com sucesso!');
  }

  function downloadSimJson() {
    const res = cachedLastBacktestResult;
    if (!res) { showToast('Nenhum resultado de simulação disponível.'); return; }
    const blob = new Blob([JSON.stringify(res, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'simulacao-' + market.id.toLowerCase() + '-' + res.endDate + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
    showToast('Dados JSON da simulação exportados.');
  }

  function update() {
    populateControls(); renderAsset(); renderRankings(); writeQuery();
  }

  if (localStorage.getItem('b3-history-theme') === 'dark') document.body.classList.add('dark');
  readQuery(); renderSummary(); renderQuality(); bindEvents(); update();
})();
