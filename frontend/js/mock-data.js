/* ==========================================================
   LEVERAGE — HARDCODED MARKET DATA & PAPER-TRADING ENGINE
   Unified static dataset + localStorage state across all pages
   ========================================================== */
(function (global) {
  var STORAGE_KEY = 'leverage_static_state_v1';

  var INDICES = [
    { symbol: 'NIFTY', name: 'NIFTY 50', price: 24685.40, prevClose: 24543.10, open: 24590.00, high: 24722.85, low: 24562.20, kind: 'Index' },
    { symbol: 'SENSEX', name: 'BSE SENSEX', price: 81142.65, prevClose: 80718.30, open: 80845.00, high: 81290.40, low: 80795.10, kind: 'Index' },
    { symbol: 'BANKNIFTY', name: 'BANK NIFTY', price: 52890.15, prevClose: 52510.80, open: 52615.00, high: 53012.50, low: 52488.30, kind: 'Index' },
    { symbol: 'FINNIFTY', name: 'NIFTY FIN SERVICE', price: 24312.80, prevClose: 24189.40, open: 24210.00, high: 24365.00, low: 24155.40, kind: 'Index' },
    { symbol: 'MIDCAP', name: 'NIFTY MIDCAP 100', price: 57420.55, prevClose: 57595.20, open: 57580.00, high: 57640.00, low: 57285.10, kind: 'Index' }
  ];

  var STOCKS = [
    { symbol: 'TCS', name: 'Tata Consultancy Services', sector: 'IT', cap: 'Large', price: 4186.40, prevClose: 4092.10, volume: 4280000, avgVol: 2400000, pe: 31.2, pb: 14.8, roe: 48.5, mcapCr: 1514200, divYield: 1.42, w52H: 4592, w52L: 3591, aiScore: 88, rating: 'STRONG BUY', target: 4520, sl: 3980 },
    { symbol: 'INFY', name: 'Infosys Ltd', sector: 'IT', cap: 'Large', price: 1924.80, prevClose: 1879.60, volume: 7850000, avgVol: 5100000, pe: 28.4, pb: 8.9, roe: 31.4, mcapCr: 798500, divYield: 2.15, w52H: 1991, w52L: 1358, aiScore: 84, rating: 'BUY', target: 2080, sl: 1835 },
    { symbol: 'HCLTECH', name: 'HCL Technologies', sector: 'IT', cap: 'Large', price: 1872.30, prevClose: 1844.50, volume: 3120000, avgVol: 2600000, pe: 29.1, pb: 7.4, roe: 25.2, mcapCr: 508200, divYield: 2.78, w52H: 1945, w52L: 1235, aiScore: 79, rating: 'BUY', target: 1995, sl: 1790 },
    { symbol: 'HDFCBANK', name: 'HDFC Bank Ltd', sector: 'Banking', cap: 'Large', price: 1784.25, prevClose: 1756.40, volume: 15420000, avgVol: 11800000, pe: 19.8, pb: 2.9, roe: 16.4, mcapCr: 1358400, divYield: 1.09, w52H: 1812, w52L: 1363, aiScore: 86, rating: 'STRONG BUY', target: 1940, sl: 1705 },
    { symbol: 'ICICIBANK', name: 'ICICI Bank Ltd', sector: 'Banking', cap: 'Large', price: 1318.90, prevClose: 1291.20, volume: 12150000, avgVol: 9200000, pe: 19.2, pb: 3.4, roe: 18.7, mcapCr: 928600, divYield: 0.76, w52H: 1362, w52L: 985, aiScore: 91, rating: 'STRONG BUY', target: 1445, sl: 1260 },
    { symbol: 'SBIN', name: 'State Bank of India', sector: 'Banking', cap: 'Large', price: 842.60, prevClose: 834.10, volume: 14800000, avgVol: 13500000, pe: 10.6, pb: 1.8, roe: 17.9, mcapCr: 751900, divYield: 1.62, w52H: 912, w52L: 601, aiScore: 80, rating: 'BUY', target: 920, sl: 805 },
    { symbol: 'KOTAKBANK', name: 'Kotak Mahindra Bank', sector: 'Banking', cap: 'Large', price: 1768.40, prevClose: 1792.80, volume: 5620000, avgVol: 4800000, pe: 18.9, pb: 2.6, roe: 14.3, mcapCr: 351400, divYield: 0.11, w52H: 1942, w52L: 1543, aiScore: 61, rating: 'HOLD', target: 1860, sl: 1710 },
    { symbol: 'AXISBANK', name: 'Axis Bank Ltd', sector: 'Banking', cap: 'Large', price: 1164.75, prevClose: 1152.10, volume: 6840000, avgVol: 6100000, pe: 13.8, pb: 2.2, roe: 16.5, mcapCr: 360100, divYield: 0.09, w52H: 1339, w52L: 995, aiScore: 76, rating: 'BUY', target: 1275, sl: 1110 },
    { symbol: 'RELIANCE', name: 'Reliance Industries', sector: 'Energy', cap: 'Large', price: 1294.50, prevClose: 1278.90, volume: 18240000, avgVol: 12100000, pe: 24.8, pb: 2.2, roe: 9.8, mcapCr: 1752000, divYield: 0.39, w52H: 1608, w52L: 1217, aiScore: 82, rating: 'BUY', target: 1420, sl: 1240 },
    { symbol: 'ONGC', name: 'Oil & Natural Gas Corp', sector: 'Energy', cap: 'Large', price: 258.40, prevClose: 263.95, volume: 16400000, avgVol: 14200000, pe: 7.9, pb: 0.9, roe: 13.8, mcapCr: 325100, divYield: 4.74, w52H: 345, w52L: 205, aiScore: 54, rating: 'HOLD', target: 280, sl: 245 },
    { symbol: 'NTPC', name: 'NTPC Ltd', sector: 'Energy', cap: 'Large', price: 374.20, prevClose: 369.50, volume: 11300000, avgVol: 10100000, pe: 17.5, pb: 2.1, roe: 12.6, mcapCr: 362800, divYield: 2.08, w52H: 448, w52L: 289, aiScore: 74, rating: 'BUY', target: 410, sl: 356 },
    { symbol: 'TATAMOTORS', name: 'Tata Motors Ltd', sector: 'Auto', cap: 'Large', price: 792.15, prevClose: 814.30, volume: 14950000, avgVol: 10800000, pe: 9.4, pb: 3.1, roe: 28.4, mcapCr: 291500, divYield: 0.38, w52H: 1179, w52L: 718, aiScore: 77, rating: 'ACCUMULATE', target: 890, sl: 755 },
    { symbol: 'M&M', name: 'Mahindra & Mahindra', sector: 'Auto', cap: 'Large', price: 3042.60, prevClose: 2978.40, volume: 3420000, avgVol: 2400000, pe: 31.6, pb: 5.8, roe: 18.9, mcapCr: 378400, divYield: 0.69, w52H: 3222, w52L: 1575, aiScore: 87, rating: 'STRONG BUY', target: 3290, sl: 2900 },
    { symbol: 'MARUTI', name: 'Maruti Suzuki India', sector: 'Auto', cap: 'Large', price: 11420.00, prevClose: 11495.50, volume: 580000, avgVol: 520000, pe: 25.1, pb: 4.1, roe: 16.2, mcapCr: 359000, divYield: 1.09, w52H: 13680, w52L: 9832, aiScore: 68, rating: 'HOLD', target: 12100, sl: 11050 },
    { symbol: 'SUNPHARMA', name: 'Sun Pharmaceutical', sector: 'Pharma', cap: 'Large', price: 1814.90, prevClose: 1778.20, volume: 3250000, avgVol: 2200000, pe: 38.4, pb: 6.4, roe: 17.1, mcapCr: 435400, divYield: 0.74, w52H: 1960, w52L: 1208, aiScore: 85, rating: 'BUY', target: 1975, sl: 1740 },
    { symbol: 'DRREDDY', name: 'Dr. Reddys Laboratories', sector: 'Pharma', cap: 'Mid', price: 1248.60, prevClose: 1258.40, volume: 1890000, avgVol: 1700000, pe: 18.6, pb: 3.4, roe: 19.2, mcapCr: 104200, divYield: 0.64, w52H: 1421, w52L: 1096, aiScore: 71, rating: 'HOLD', target: 1340, sl: 1195 },
    { symbol: 'CIPLA', name: 'Cipla Ltd', sector: 'Pharma', cap: 'Mid', price: 1492.40, prevClose: 1471.80, volume: 2140000, avgVol: 1850000, pe: 26.8, pb: 4.3, roe: 16.5, mcapCr: 120500, divYield: 0.87, w52H: 1702, w52L: 1192, aiScore: 78, rating: 'BUY', target: 1615, sl: 1425 },
    { symbol: 'ITC', name: 'ITC Ltd', sector: 'FMCG', cap: 'Large', price: 472.80, prevClose: 468.90, volume: 13800000, avgVol: 11500000, pe: 28.6, pb: 8.1, roe: 28.9, mcapCr: 591200, divYield: 2.91, w52H: 528, w52L: 399, aiScore: 75, rating: 'BUY', target: 515, sl: 454 },
    { symbol: 'HINDUNILVR', name: 'Hindustan Unilever', sector: 'FMCG', cap: 'Large', price: 2418.30, prevClose: 2452.70, volume: 2340000, avgVol: 1950000, pe: 54.8, pb: 11.2, roe: 20.3, mcapCr: 568200, divYield: 1.74, w52H: 3035, w52L: 2172, aiScore: 52, rating: 'HOLD', target: 2560, sl: 2340 },
    { symbol: 'TATASTEEL', name: 'Tata Steel Ltd', sector: 'Metal', cap: 'Mid', price: 148.65, prevClose: 152.40, volume: 42500000, avgVol: 32000000, pe: 34.2, pb: 2.0, roe: 6.8, mcapCr: 185500, divYield: 2.42, w52H: 184, w52L: 128, aiScore: 58, rating: 'HOLD', target: 164, sl: 141 },
    { symbol: 'JSWSTEEL', name: 'JSW Steel Ltd', sector: 'Metal', cap: 'Large', price: 984.50, prevClose: 976.20, volume: 2980000, avgVol: 2500000, pe: 29.4, pb: 3.1, roe: 11.4, mcapCr: 240700, divYield: 0.74, w52H: 1063, w52L: 762, aiScore: 72, rating: 'BUY', target: 1065, sl: 940 },
    { symbol: 'LT', name: 'Larsen & Toubro', sector: 'Infra', cap: 'Large', price: 3684.20, prevClose: 3612.80, volume: 2680000, avgVol: 2100000, pe: 36.8, pb: 5.7, roe: 15.8, mcapCr: 506500, divYield: 0.76, w52H: 3963, w52L: 3175, aiScore: 89, rating: 'STRONG BUY', target: 3980, sl: 3530 },
    { symbol: 'BHARTIARTL', name: 'Bharti Airtel Ltd', sector: 'Telecom', cap: 'Large', price: 1642.10, prevClose: 1618.45, volume: 6150000, avgVol: 4900000, pe: 62.5, pb: 10.4, roe: 16.9, mcapCr: 935800, divYield: 0.49, w52H: 1779, w52L: 988, aiScore: 83, rating: 'BUY', target: 1785, sl: 1575 },
    { symbol: 'ADANIPORTS', name: 'Adani Ports & SEZ', sector: 'Infra', cap: 'Large', price: 1264.80, prevClose: 1288.20, volume: 4720000, avgVol: 3900000, pe: 26.4, pb: 4.9, roe: 18.6, mcapCr: 273200, divYield: 0.47, w52H: 1621, w52L: 995, aiScore: 67, rating: 'HOLD', target: 1370, sl: 1205 },
    { symbol: 'COFORGE', name: 'Coforge Ltd', sector: 'IT', cap: 'Mid', price: 2252.00, prevClose: 2122.00, volume: 3840000, avgVol: 1900000, pe: 46.2, pb: 9.8, roe: 22.1, mcapCr: 75400, divYield: 0.85, w52H: 2340, w52L: 1410, aiScore: 86, rating: 'STRONG BUY', target: 2460, sl: 2110 },
    { symbol: 'DIXON', name: 'Dixon Technologies', sector: 'Infra', cap: 'Mid', price: 13477.00, prevClose: 12785.00, volume: 1920000, avgVol: 950000, pe: 92.4, pb: 28.5, roe: 31.2, mcapCr: 81200, divYield: 0.04, w52H: 14200, w52L: 6850, aiScore: 84, rating: 'BUY', target: 14500, sl: 12700 },
    { symbol: 'LAURUSLABS', name: 'Laurus Labs Ltd', sector: 'Pharma', cap: 'Small', price: 592.40, prevClose: 558.10, volume: 9650000, avgVol: 4800000, pe: 58.1, pb: 6.9, roe: 11.8, mcapCr: 31900, divYield: 0.18, w52H: 618, w52L: 382, aiScore: 81, rating: 'BUY', target: 645, sl: 555 },
    { symbol: 'SUZLON', name: 'Suzlon Energy Ltd', sector: 'Energy', cap: 'Mid', price: 62.85, prevClose: 64.90, volume: 54200000, avgVol: 39000000, pe: 64.2, pb: 16.4, roe: 24.5, mcapCr: 85600, divYield: 0.00, w52H: 86, w52L: 36, aiScore: 73, rating: 'HOLD', target: 72, sl: 58 },
    { symbol: 'CDSL', name: 'Central Depository Services', sector: 'Banking', cap: 'Small', price: 1684.50, prevClose: 1612.20, volume: 6420000, avgVol: 3100000, pe: 56.4, pb: 20.2, roe: 34.8, mcapCr: 35200, divYield: 0.65, w52H: 1989, w52L: 925, aiScore: 85, rating: 'BUY', target: 1840, sl: 1590 },
    { symbol: 'KPITTECH', name: 'KPIT Technologies', sector: 'IT', cap: 'Small', price: 1388.20, prevClose: 1426.80, volume: 3290000, avgVol: 2100000, pe: 51.8, pb: 14.2, roe: 27.9, mcapCr: 38100, divYield: 0.48, w52H: 1928, w52L: 1290, aiScore: 69, rating: 'HOLD', target: 1510, sl: 1320 }
  ];

  var SECTORS = [
    { id: 'Banking', name: 'Banking', indexName: 'BANK NIFTY', pct: 1.68, weight: 'xl' },
    { id: 'IT', name: 'IT', indexName: 'NIFTY IT', pct: 2.14, weight: 'tall' },
    { id: 'Infra', name: 'Infra', indexName: 'NIFTY INFRA', pct: 1.42, weight: 'md' },
    { id: 'Pharma', name: 'Pharma', indexName: 'NIFTY PHARMA', pct: 1.15, weight: 'md' },
    { id: 'Energy', name: 'Energy', indexName: 'NIFTY ENERGY', pct: 0.46, weight: 'md' },
    { id: 'FMCG', name: 'FMCG', indexName: 'NIFTY FMCG', pct: -0.62, weight: 'md' },
    { id: 'Auto', name: 'Auto', indexName: 'NIFTY AUTO', pct: -0.94, weight: 'md' },
    { id: 'Metal', name: 'Metal', indexName: 'NIFTY METAL', pct: -1.48, weight: 'md' },
    { id: 'Telecom', name: 'Telecom', indexName: 'NIFTY TELECOM', pct: 1.46, weight: 'md' }
  ];

  var OPTIONS_SIGNALS = [
    { id: 'opt-1', underlying: 'NIFTY', strategy: 'Bull Call Spread', legs: 'Buy 24650 CE • Sell 24850 CE', expiry: '12 Dec (Weekly)', pop: 68, maxProfit: 6850, maxLoss: 3150, rr: '1 : 2.17', bias: 'Bullish', ivRank: 34 },
    { id: 'opt-2', underlying: 'BANKNIFTY', strategy: 'Iron Condor', legs: 'Sell 52500 PE / 53400 CE + Wings', expiry: '18 Dec (Weekly)', pop: 74, maxProfit: 5400, maxLoss: 4600, rr: '1 : 1.17', bias: 'Rangebound', ivRank: 46 },
    { id: 'opt-3', underlying: 'RELIANCE', strategy: 'Covered Call', legs: 'Hold Equity • Sell 1340 CE', expiry: '26 Dec (Monthly)', pop: 79, maxProfit: 11200, maxLoss: 0, rr: 'Income', bias: 'Mild Bullish', ivRank: 28 },
    { id: 'opt-4', underlying: 'FINNIFTY', strategy: 'Long Straddle', legs: 'Buy 24300 CE + Buy 24300 PE', expiry: '10 Dec (Expiry)', pop: 49, maxProfit: 'Unlimited', maxLoss: 6200, rr: 'Event Play', bias: 'Volatility', ivRank: 21 }
  ];

  var OPTION_CHAIN = [
    { strike: 24450, ceOI: 1842000, ceChg: 4.2, ceIV: 13.8, ceDelta: 0.72, ceLTP: 298.40, peOI: 3420000, peChg: 18.4, peIV: 14.1, peDelta: -0.28, peLTP: 46.20 },
    { strike: 24500, ceOI: 2650000, ceChg: -3.1, ceIV: 13.5, ceDelta: 0.66, ceLTP: 256.80, peOI: 5180000, peChg: 24.6, peIV: 13.7, peDelta: -0.34, peLTP: 61.50 },
    { strike: 24550, ceOI: 2120000, ceChg: 6.4, ceIV: 13.2, ceDelta: 0.60, ceLTP: 214.30, peOI: 4210000, peChg: 15.2, peIV: 13.4, peDelta: -0.40, peLTP: 78.90 },
    { strike: 24600, ceOI: 3480000, ceChg: 9.8, ceIV: 12.9, ceDelta: 0.54, ceLTP: 176.50, peOI: 6420000, peChg: 31.2, peIV: 13.1, peDelta: -0.46, peLTP: 101.40 },
    { strike: 24650, ceOI: 4190000, ceChg: 12.5, ceIV: 12.6, ceDelta: 0.49, ceLTP: 142.10, peOI: 5890000, peChg: 22.8, peIV: 12.8, peDelta: -0.51, peLTP: 124.80 },
    { strike: 24700, ceOI: 6850000, ceChg: 38.4, ceIV: 12.4, ceDelta: 0.43, ceLTP: 111.60, peOI: 4620000, peChg: 11.4, peIV: 12.6, peDelta: -0.57, peLTP: 152.30 },
    { strike: 24750, ceOI: 5420000, ceChg: 21.0, ceIV: 12.5, ceDelta: 0.37, ceLTP: 84.90, peOI: 2980000, peChg: -4.2, peIV: 12.7, peDelta: -0.63, peLTP: 185.40 },
    { strike: 24800, ceOI: 7920000, ceChg: 29.6, ceIV: 12.8, ceDelta: 0.31, ceLTP: 62.40, peOI: 2140000, peChg: -8.5, peIV: 13.0, peDelta: -0.69, peLTP: 222.80 },
    { strike: 24850, ceOI: 6110000, ceChg: 16.3, ceIV: 13.1, ceDelta: 0.25, ceLTP: 44.20, peOI: 1420000, peChg: -11.0, peIV: 13.4, peDelta: -0.75, peLTP: 263.50 },
    { strike: 24900, ceOI: 8450000, ceChg: 19.2, ceIV: 13.5, ceDelta: 0.19, ceLTP: 30.80, peOI: 1120000, peChg: -14.2, peIV: 13.9, peDelta: -0.81, peLTP: 308.10 }
  ];

  var MUTUAL_FUNDS = [
    { id: 'mf-ppfc', name: 'Parag Parikh Flexi Cap Fund', category: 'Flexi Cap', nav: 86.42, cagr1Y: 26.8, cagr3Y: 19.4, cagr5Y: 24.6, expense: 0.58, aumCr: 82450, sharpe: 1.62, risk: 'Moderately High', rating: 5, rec: 'Top Core Pick' },
    { id: 'mf-qsc', name: 'Quant Small Cap Fund Direct', category: 'Small Cap', nav: 274.18, cagr1Y: 34.2, cagr3Y: 28.9, cagr5Y: 39.4, expense: 0.64, aumCr: 26810, sharpe: 1.48, risk: 'Very High', rating: 5, rec: 'High Alpha' },
    { id: 'mf-hdfcmid', name: 'HDFC Mid-Cap Opportunities', category: 'Mid Cap', nav: 192.65, cagr1Y: 29.5, cagr3Y: 26.1, cagr5Y: 27.8, expense: 0.76, aumCr: 74120, sharpe: 1.54, risk: 'Very High', rating: 5, rec: 'Momentum Pick' },
    { id: 'mf-nippon', name: 'Nippon India Large Cap Fund', category: 'Large Cap', nav: 94.15, cagr1Y: 21.4, cagr3Y: 17.8, cagr5Y: 19.2, expense: 0.68, aumCr: 34200, sharpe: 1.38, risk: 'High', rating: 4, rec: 'Stability Pick' },
    { id: 'mf-sbic', name: 'SBI Contra Direct Plan Growth', category: 'Contra / Value', nav: 388.90, cagr1Y: 27.1, cagr3Y: 24.5, cagr5Y: 28.9, expense: 0.61, aumCr: 41800, sharpe: 1.59, risk: 'Very High', rating: 5, rec: 'Value Leader' },
    { id: 'mf-icicitech', name: 'ICICI Pru Technology Direct', category: 'Sectoral IT', nav: 214.30, cagr1Y: 31.8, cagr3Y: 14.2, cagr5Y: 26.4, expense: 0.89, aumCr: 13900, sharpe: 1.12, risk: 'Very High', rating: 4, rec: 'Sector Play' }
  ];

  var NEWS_ITEMS = [
    {
      id: 'n1',
      title: 'IT majors rally 2% as US enterprise deal pipeline strengthens for Q4',
      ticker: 'TCS',
      category: 'Earnings',
      sentiment: 'Bullish',
      score: 88,
      time: '12 mins ago',
      summary: 'TCS, Infosys, and HCLTech lead Nifty IT higher after commentary on BFSI cloud modernization.',
      body: '<p>Indian tier-1 technology stocks rallied strongly in afternoon trade led by <strong>TCS (+2.30%)</strong> and <strong>Infosys (+2.40%)</strong> following resilient North American BFSI discretionary deal closures.</p><ul><li>Deal TCV conversions improved sequentially across cloud migration and GenAI workflow automation.</li><li>Nifty IT outperformed the benchmark Nifty 50 by over 150 bps intraday.</li></ul><blockquote>Institutional desks note steady FII accumulation in large-cap IT ahead of Q3 earnings previews.</blockquote>'
    },
    {
      id: 'n2',
      title: 'Private banks lift Bank Nifty above 52,850 on steady credit growth',
      ticker: 'ICICIBANK',
      category: 'Markets',
      sentiment: 'Bullish',
      score: 84,
      time: '28 mins ago',
      summary: 'ICICI Bank and HDFC Bank gain over 1.5% each as deposit mobilization stabilizes.',
      body: '<p><strong>ICICI Bank</strong> and <strong>HDFC Bank</strong> powered Bank Nifty higher by +0.72% today as latest fortnightly credit-deposit metrics showed healthy retail loan traction with stable NIMs.</p><p>Options data shows heavy Put writing at the <code>52,500</code> strike, signalling strong near-term institutional support.</p>'
    },
    {
      id: 'n3',
      title: 'Auto pack cools off on European EV demand caution; M&M bucks trend',
      ticker: 'TATAMOTORS',
      category: 'Sector',
      sentiment: 'Bearish',
      score: 34,
      time: '46 mins ago',
      summary: 'Tata Motors dips 2.7% on JLR European margin commentary while domestic SUV leader M&M gains 2.1%.',
      body: '<p>Divergence emerged within Nifty Auto as <strong>Tata Motors</strong> eased -2.72% on softer European luxury EV guidance, whereas <strong>Mahindra &amp; Mahindra</strong> climbed +2.15% on record SUV order-book momentum.</p>'
    },
    {
      id: 'n4',
      title: 'L&T bags ₹4,800 Cr grid transmission & infra EPC order across Middle East',
      ticker: 'LT',
      category: 'Corporate',
      sentiment: 'Bullish',
      score: 91,
      time: '1 hr ago',
      summary: 'Larsen & Toubro strengthens FY27 order book visibility with new ultra-high-voltage substation win.',
      body: '<p><strong>Larsen &amp; Toubro</strong> announced a significant grid transmission order win valued between ₹2,500–5,000 Cr, reinforcing strong international capex execution and supporting its <code>STRONG BUY</code> institutional consensus.</p>'
    },
    {
      id: 'n5',
      title: 'Metal stocks slip on softer Chinese industrial restocking cues',
      ticker: 'TATASTEEL',
      category: 'Commodities',
      sentiment: 'Bearish',
      score: 28,
      time: '2 hrs ago',
      summary: 'Tata Steel falls 2.4% as regional HRC steel spreads compress marginally.',
      body: '<p>Base metal counters faced mild profit booking following subdued industrial demand prints from East Asia, dragging <strong>Nifty Metal (-1.48%)</strong> to the bottom of today\'s sector leaderboard.</p>'
    },
    {
      id: 'n6',
      title: 'Sun Pharma US specialty portfolio crosses milestone quarterly run-rate',
      ticker: 'SUNPHARMA',
      category: 'Pharma',
      sentiment: 'Bullish',
      score: 82,
      time: '3 hrs ago',
      summary: 'Specialty dermatology prescription growth drives margin expansion expectations.',
      body: '<p><strong>Sun Pharmaceutical</strong> gained +2.06% as analysts raised FY27 EPS estimates on sustained US specialty prescription growth and cleaner USFDA facility compliance.</p>'
    },
    {
      id: 'n7',
      title: 'Dixon Technologies expands smartphone & EMS assembly capacity in Noida',
      ticker: 'DIXON',
      category: 'Corporate',
      sentiment: 'Bullish',
      score: 86,
      time: '4 hrs ago',
      summary: 'New PLI-backed production lines expected to lift FY27 electronics revenue.',
      body: '<p><strong>Dixon Technologies</strong> rallied over +5.4% after outlining capex for two new domestic electronics manufacturing lines supporting Tier-1 global OEMs.</p>'
    },
    {
      id: 'n8',
      title: 'CDSL demat account additions hit fresh monthly high on retail participation',
      ticker: 'CDSL',
      category: 'Markets',
      sentiment: 'Bullish',
      score: 85,
      time: '5 hrs ago',
      summary: 'Strong SIP & IPO activity continues to drive depository transaction revenues.',
      body: '<p><strong>CDSL</strong> gained +4.48% following record monthly depository account openings and elevated cash-market settlement volumes.</p>'
    },
    {
      id: 'n9',
      title: 'Reliance Industries retail & digital arms post steady margin expansion',
      ticker: 'RELIANCE',
      category: 'Earnings',
      sentiment: 'Bullish',
      score: 79,
      time: '6 hrs ago',
      summary: 'Jio ARPU improvement and omni-channel retail scaling support consolidated EBITDA.',
      body: '<p><strong>Reliance Industries</strong> traded +1.22% higher as brokerage desks highlighted improving telecom ARPU trajectories and resilient O2C refining cracks.</p>'
    }
  ];

  var DEFAULT_STATE = {
    user: { name: 'Sohan Chaudhari', email: 'sohan@leveragx.tech', loggedIn: true },
    balance: 942650.00,
    autoExecute: true,
    alerts: [],             // price alerts are per user (see the alerts section): nobody starts with demo ones
    alertHistory: [],
    watchlist: ['TCS', 'INFY', 'HDFCBANK', 'ICICIBANK', 'RELIANCE', 'LT', 'SUNPHARMA', 'M&M'],
    positions: [
      { id: 'pos-1', symbol: 'INFY', side: 'LONG', qty: 25, entry: 1882.00, sl: 1835.00, tp: 1980.00, time: 'Today 09:42 IST' },
      { id: 'pos-2', symbol: 'HDFCBANK', side: 'LONG', qty: 30, entry: 1762.50, sl: 1720.00, tp: 1840.00, time: 'Today 10:15 IST' },
      { id: 'pos-3', symbol: 'TATAMOTORS', side: 'SHORT', qty: 40, entry: 806.00, sl: 825.00, tp: 775.00, time: 'Today 11:08 IST' }
    ],
    history: [
      { id: 'hist-1', symbol: 'ICICIBANK', side: 'LONG', qty: 40, entry: 1285.00, exit: 1314.50, pnl: 1180.00, closedAt: 'Yesterday 15:10 IST' },
      { id: 'hist-2', symbol: 'TCS', side: 'LONG', qty: 15, entry: 4080.00, exit: 4165.00, pnl: 1275.00, closedAt: '05 Dec 14:32 IST' },
      { id: 'hist-3', symbol: 'ONGC', side: 'LONG', qty: 120, entry: 266.50, exit: 261.20, pnl: -636.00, closedAt: '04 Dec 11:50 IST' }
    ]
  };

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULT_STATE));
      var parsed = JSON.parse(raw);
      delete parsed.alerts; delete parsed.alertHistory;     // alerts used to be saved here, shared by everybody and seeded with demo ones: they are per user now
      return Object.assign(JSON.parse(JSON.stringify(DEFAULT_STATE)), parsed);
    } catch (e) {
      return JSON.parse(JSON.stringify(DEFAULT_STATE));
    }
  }

  var state = loadState();
  function saveState() {
    try {
      var keep = Object.assign({}, state);
      delete keep.alerts; delete keep.alertHistory;          // saved separately, per user
      localStorage.setItem(STORAGE_KEY, JSON.stringify(keep));
    } catch (e) {}
  }
  saveState();                                                // rewrites an old save without the demo alerts it used to carry

  function findInstrument(symbol) {
    var s = (symbol || '').toUpperCase();
    return INDICES.find(function (x) { return x.symbol === s; }) ||
           STOCKS.find(function (x) { return x.symbol === s; }) ||
           STOCKS[0];
  }

  function pctChange(item) {
    if (!item || !item.prevClose) return 0;
    return ((item.price - item.prevClose) / item.prevClose) * 100;
  }

  /* Demo series times follow NSE sessions (Mon–Fri, 09:15–15:30 IST).
     Lightweight Charts renders timestamps as UTC, so each time carries the
     IST wall-clock value ("IST-as-UTC") and the axis reads in IST. */
  var IST_OFFSET_MS = 330 * 60 * 1000;
  var SESSION_OPEN_MIN = 9 * 60 + 15;   // 09:15
  var SESSION_CLOSE_MIN = 15 * 60 + 30; // 15:30

  /* One clock for the whole app: this device's clock + clockOffsetMs. The offset (server time minus device time) is measured
     against the backend by data-service.js (live mode); in mock mode it stays 0, i.e. the device clock. The header clock, the
     session maths and the market status all read it, so they can never disagree. */
  var clockOffsetMs = 0, clockSynced = false;
  function nowMs() { return Date.now() + clockOffsetMs; }
  function setClock(offsetMs, synced) {
    var changed = offsetMs !== clockOffsetMs || !!synced !== clockSynced;
    clockOffsetMs = offsetMs; clockSynced = !!synced;
    if (changed) { try { global.dispatchEvent(new CustomEvent('leverage:clock')); } catch (e) {} }
  }
  function istWallClockNow() {
    return new Date(nowMs() + IST_OFFSET_MS); // read with getUTC* = IST clock
  }
  function isWeekday(d) {
    var day = d.getUTCDay();
    return day !== 0 && day !== 6;
  }
  function dayStartUtc(d) {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  // Most recent session day (today if the session has started, else the previous weekday)
  // and the last minute that has traded in it.
  function lastSession() {
    var now = istWallClockNow();
    var mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    var day = new Date(dayStartUtc(now));
    var endMin = SESSION_CLOSE_MIN;
    if (isWeekday(day) && mins >= SESSION_OPEN_MIN) {
      endMin = Math.min(mins, SESSION_CLOSE_MIN);
    } else {
      do { day = new Date(day.getTime() - 86400000); } while (!isWeekday(day));
    }
    return { day: day, endMin: endMin };
  }
  function previousWeekdays(fromDay, n) {
    var days = [], d = new Date(fromDay.getTime());
    while (days.length < n) {
      if (isWeekday(d)) days.unshift(new Date(d.getTime()));
      d = new Date(d.getTime() - 86400000);
    }
    return days;
  }
  function sessionTimes(range) {
    var last = lastSession();
    var times = [];
    function pushDay(day, stepMin, endMin) {
      for (var m = SESSION_OPEN_MIN; m <= endMin; m += stepMin) {
        times.push(Math.floor((dayStartUtc(day) + m * 60000) / 1000));
      }
    }
    if (range === '1D') {
      // Early in a session (< 1 hour of bars) prepend the previous session,
      // like TradingView's intraday view, so the chart never collapses to a line.
      if (last.endMin - SESSION_OPEN_MIN < 60) {
        pushDay(previousWeekdays(new Date(last.day.getTime() - 86400000), 1)[0], 5, SESSION_CLOSE_MIN);
      }
      pushDay(last.day, 5, last.endMin);                                   // 5-min bars
    } else if (range === '1W') {
      previousWeekdays(last.day, 5).forEach(function (d, i, arr) {         // 30-min bars, 5 sessions
        pushDay(d, 30, i === arr.length - 1 ? last.endMin : SESSION_CLOSE_MIN);
      });
    } else {
      var n = range === '1M' ? 22 : 250;                                   // daily closes
      previousWeekdays(last.day, n).forEach(function (d) {
        times.push(Math.floor((dayStartUtc(d) + SESSION_CLOSE_MIN * 60000) / 1000));
      });
    }
    if (times.length < 2) times.unshift(times[0] - 300);                    // session just opened
    return times;
  }

  function generateSeries(symbol, range) {
    var inst = findInstrument(symbol);
    var base = inst.prevClose || inst.price * 0.99;
    var target = inst.price;
    var times = sessionTimes(range);
    var count = times.length;
    var seed = symbol.split('').reduce(function (a, c) { return a + c.charCodeAt(0); }, 0);
    var freq = 21 / count; // keep a similar number of swings whatever the bar count
    var points = [];

    for (var i = 0; i < count; i++) {
      var progress = count > 1 ? i / (count - 1) : 1;
      var wave = Math.sin(i * 0.35 * freq * 3 + seed) * 0.0045 + Math.cos(i * 0.17 * freq * 3 + seed * 0.5) * 0.003;
      var val = base + (target - base) * progress + base * wave * (1 - progress * 0.5);
      if (i === count - 1) val = target;
      var spread = val * 0.0022;
      points.push({
        time: times[i],
        open: Number((val - spread * 0.4).toFixed(2)),
        high: Number((val + spread).toFixed(2)),
        low: Number((val - spread).toFixed(2)),
        close: Number(val.toFixed(2)),
        value: Number(val.toFixed(2))
      });
    }
    return points;
  }

  /* Earlier bars before a series, so the chart can be scrolled back and zoomed out.
     Deterministic mean-reverting walk that ends exactly at the first bar of the series. */
  function generateHistory(symbol, range, points) {
    if (!points || !points.length) return [];
    var stepMin = range === '1D' ? 5 : range === '1W' ? 30 : 1440;
    var n = Math.min(900, Math.max(60, points.length * 3));
    var seed = symbol.split('').reduce(function (a, c) { return a + c.charCodeAt(0); }, 7);
    var t = points[0].time, v = points[0].close, anchor = v, out = [];
    function prevBar(tt) {
      var d = new Date(tt * 1000), mins = d.getUTCHours() * 60 + d.getUTCMinutes();
      if (stepMin >= 1440) { do { tt -= 86400; } while (!isWeekday(new Date(tt * 1000))); return tt; }
      if (mins - stepMin >= SESSION_OPEN_MIN) return tt - stepMin * 60;
      var day = new Date(dayStartUtc(d));
      do { day = new Date(day.getTime() - 86400000); } while (!isWeekday(day));
      return Math.floor((day.getTime() + SESSION_CLOSE_MIN * 60000) / 1000);
    }
    for (var i = 1; i <= n; i++) {
      t = prevBar(t);
      var noise = Math.sin(i * 1.7 + seed) * 0.0035 + Math.cos(i * 0.61 + seed * 0.3) * 0.0045 + Math.sin(i * 0.11 + seed) * 0.006;
      v = v + (anchor - v) * 0.015 + anchor * noise * 0.35;
      var c = Number(v.toFixed(2));
      out.unshift({ time: t, open: c, high: c, low: c, close: c, value: c });
    }
    return out;
  }

  function getPositionPnl(pos) {
    var inst = findInstrument(pos.symbol);
    var cmp = inst ? inst.price : pos.entry;
    var diff = pos.side === 'SHORT' ? (pos.entry - cmp) : (cmp - pos.entry);
    return { cmp: cmp, pnl: diff * pos.qty, pct: pos.entry > 0 ? (diff / pos.entry) * 100 : 0 };
  }

  function getTotalUnrealizedPnl() {
    return state.positions.reduce(function (sum, p) { return sum + getPositionPnl(p).pnl; }, 0);
  }

  function placeOrder(order) {
    var inst = findInstrument(order.symbol);
    var price = Number(order.limit) > 0 ? Number(order.limit) : inst.price;   // paper limit orders fill at the limit price
    var qty = Math.max(1, parseInt(order.qty || 1, 10));
    var cost = price * qty;
    if (cost > state.balance) return { ok: false, error: 'Insufficient virtual margin for this quantity.' };
    state.balance = Number((state.balance - cost * 0.2).toFixed(2)); // 5x intraday paper margin
    state.positions.unshift({
      id: 'pos-' + Date.now(),
      symbol: inst.symbol,
      side: order.side === 'SELL' ? 'SHORT' : 'LONG',
      qty: qty,
      entry: price,
      sl: order.sl ? Number(order.sl) : Number((price * (order.side === 'SELL' ? 1.03 : 0.97)).toFixed(2)),
      tp: order.tp ? Number(order.tp) : Number((price * (order.side === 'SELL' ? 0.95 : 1.05)).toFixed(2)),
      time: 'Just now'
    });
    saveState();
    return { ok: true, price: price, symbol: inst.symbol, qty: qty };
  }

  /* A2: edit stop-loss / target of an open position (paper).
     LONG: SL below and TP above the current price; SHORT: the reverse. */
  function fmtINR(n) {
    return '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function updatePositionLevels(posId, sl, tp) {
    var pos = state.positions.find(function (p) { return p.id === posId; });
    if (!pos) return { ok: false, error: 'Position not found.' };
    sl = Number(sl); tp = Number(tp);
    if (!(sl > 0) || !(tp > 0)) return { ok: false, error: 'Enter a stop-loss and a target above 0.' };
    var cmp = getPositionPnl(pos).cmp;
    if (pos.side === 'LONG') {
      if (sl >= cmp) return { ok: false, error: 'For a long position the stop-loss must be below the current price (' + fmtINR(cmp) + ').' };
      if (tp <= cmp) return { ok: false, error: 'For a long position the target must be above the current price (' + fmtINR(cmp) + ').' };
    } else {
      if (sl <= cmp) return { ok: false, error: 'For a short position the stop-loss must be above the current price (' + fmtINR(cmp) + ').' };
      if (tp >= cmp) return { ok: false, error: 'For a short position the target must be below the current price (' + fmtINR(cmp) + ').' };
    }
    pos.sl = Number(sl.toFixed(2));
    pos.tp = Number(tp.toFixed(2));
    saveState();
    return { ok: true, position: pos };
  }

  /* A1: NSE cash-market status from the IST clock (holidays not modelled). */
  function getMarketStatus() {
    var now = istWallClockNow();
    var mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    var open = isWeekday(now) && mins >= SESSION_OPEN_MIN && mins < SESSION_CLOSE_MIN;
    var hh = String(now.getUTCHours()).padStart(2, '0');
    var mm = String(now.getUTCMinutes()).padStart(2, '0');
    var ss = String(now.getUTCSeconds()).padStart(2, '0');
    return { open: open, time: hh + ':' + mm, timeSec: hh + ':' + mm + ':' + ss };
  }

  /* A7: next NIFTY weekly expiry. NSE weekly index options expire on
     Tuesday (from 1 Sep 2025), 15:30 IST. Exchange holidays not modelled. */
  function getNextWeeklyExpiry() {
    var now = istWallClockNow();
    var mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    var day = new Date(dayStartUtc(now));
    var daysAhead = (2 - day.getUTCDay() + 7) % 7;            // 2 = Tuesday
    if (daysAhead === 0 && mins >= SESSION_CLOSE_MIN) daysAhead = 7; // today's expiry is over
    var expiry = new Date(day.getTime() + daysAhead * 86400000);
    return { date: expiry, daysAhead: daysAhead };
  }

  function closePosition(posId) {
    var idx = state.positions.findIndex(function (p) { return p.id === posId; });
    if (idx === -1) return null;
    var pos = state.positions[idx];
    var info = getPositionPnl(pos);
    state.positions.splice(idx, 1);
    state.balance = Number((state.balance + pos.entry * pos.qty * 0.2 + info.pnl).toFixed(2));
    state.history.unshift({
      id: 'hist-' + Date.now(),
      symbol: pos.symbol,
      side: pos.side,
      qty: pos.qty,
      entry: pos.entry,
      exit: info.cmp,
      pnl: Number(info.pnl.toFixed(2)),
      closedAt: 'Just now'
    });
    saveState();
    return info;
  }

  function updateSlTp(posId, sl, tp) {
    var pos = state.positions.find(function (p) { return p.id === posId; });
    if (!pos) return false;
    if (sl) pos.sl = Number(sl);
    if (tp) pos.tp = Number(tp);
    saveState();
    return true;
  }

  function toggleWatchlist(symbol) {
    var s = (symbol || '').toUpperCase();
    var idx = state.watchlist.indexOf(s);
    if (idx >= 0) state.watchlist.splice(idx, 1);
    else state.watchlist.unshift(s);
    saveState();
    return idx < 0;
  }

  function searchAll(query) {
    var q = (query || '').trim().toLowerCase();
    var out = [];
    INDICES.forEach(function (x) {
      if (!q || x.symbol.toLowerCase().includes(q) || x.name.toLowerCase().includes(q)) {
        out.push({ kind: 'Index', symbol: x.symbol, name: x.name, price: x.price, pct: pctChange(x), href: 'overview.html?ticker=' + x.symbol });
      }
    });
    STOCKS.forEach(function (x) {
      if (!q || x.symbol.toLowerCase().includes(q) || x.name.toLowerCase().includes(q) || x.sector.toLowerCase().includes(q)) {
        out.push({ kind: 'Stock', symbol: x.symbol, name: x.name, price: x.price, pct: pctChange(x), href: 'overview.html?ticker=' + x.symbol });
      }
    });
    MUTUAL_FUNDS.forEach(function (x) {
      if (!q || x.name.toLowerCase().includes(q) || x.category.toLowerCase().includes(q)) {
        out.push({ kind: 'Mutual Fund', symbol: x.category, name: x.name, price: x.nav, pct: x.cagr1Y, href: 'mf.html?fund=' + x.id });
      }
    });
    return out.slice(0, 14);
  }

  function getTapeItems() {
    return INDICES.concat(STOCKS.slice(0, 10)).map(function (x) {
      return { symbol: x.symbol, price: x.price, pct: pctChange(x) };
    });
  }

  /* === Price alerts (paper) ===
     An alert fires once when the live price crosses its level, moves to the history list and notifies every listener (the
     shell shows a toast). There is no alerts API on the backend yet, so alerts live in this browser, in one bucket per
     signed-in user (and one for guests): a new account starts with none, and nobody sees somebody else's. */
  var ALERTS_KEY = 'leverage_alerts_v1:';
  var MAX_ALERTS = 30;
  var alertListeners = [];
  var alertsWho = null;                                  // whose bucket state.alerts / state.alertHistory currently are
  var alertsSeenTs = 0;                                  // triggered alerts older than this have been seen (header bell)

  function istStamp() {                                  // text kept for old records; new ones carry a timestamp (see fmtStamp)
    var now = istWallClockNow();
    return 'Today ' + String(now.getUTCHours()).padStart(2, '0') + ':' + String(now.getUTCMinutes()).padStart(2, '0') + ' IST';
  }
  /* "Today 09:20 IST" / "Yesterday 15:02 IST" / "5 Dec 11:40 IST" from a timestamp (falls back to the old stored text) */
  function fmtStamp(ts, legacy) {
    if (!ts) return legacy || '';
    var t = new Date(ts + IST_OFFSET_MS), td = dayStartUtc(istWallClockNow());
    var diff = Math.round((td - Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())) / 86400000);
    var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return (diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : t.getUTCDate() + ' ' + MON[t.getUTCMonth()]) + ' ' +
      String(t.getUTCHours()).padStart(2, '0') + ':' + String(t.getUTCMinutes()).padStart(2, '0') + ' IST';
  }
  function isIndex(symbol) {                             // index levels are points, not rupees
    var s = String(symbol || '').toUpperCase();
    return INDICES.some(function (x) { return x.symbol === s; });
  }
  /* the instrument for exactly this symbol (any listed stock once the live layer is on), or null.
     The plain findInstrument() above falls back to the first stock, which must never be mistaken for the one asked for. */
  function alertInstrument(symbol) {
    var D = global.LEVERAGE_DATA, s = String(symbol || '').toUpperCase();
    var inst = (D && D.findInstrument ? D.findInstrument : findInstrument)(s);
    return inst && inst.symbol === s ? inst : null;
  }

  function alertsOwner() {
    var D = global.LEVERAGE_DATA, u = D && D.getUser ? D.getUser() : state.user;
    return u && u.loggedIn ? 'u:' + String(u.id != null ? u.id : (u.email || 'user')).toLowerCase() : 'guest';
  }
  function saveAlerts() {
    if (!alertsWho) return;
    try { localStorage.setItem(ALERTS_KEY + alertsWho, JSON.stringify({ alerts: state.alerts, history: state.alertHistory, seen: alertsSeenTs })); } catch (e) {}
  }
  function loadAlerts(who) {
    var b = null;
    try { b = JSON.parse(localStorage.getItem(ALERTS_KEY + who) || 'null'); } catch (e) {}
    state.alerts = b && Array.isArray(b.alerts) ? b.alerts : [];
    state.alertHistory = b && Array.isArray(b.history) ? b.history : [];
    alertsSeenTs = b && Number(b.seen) > 0 ? Number(b.seen) : 0;
  }
  function alertsChanged() { try { global.dispatchEvent(new CustomEvent('leverage:alerts')); } catch (e) {} }
  function syncAlertsOwner() {                           // the signed-in user changed (sign in / out): swap to that user's alerts
    var who = alertsOwner();
    if (who === alertsWho) return false;
    if (alertsWho) saveAlerts();
    alertsWho = who; loadAlerts(who); alertsChanged();
    return true;
  }
  global.addEventListener('leverage:auth', syncAlertsOwner);

  function checkAlerts() {
    syncAlertsOwner();
    if (!state.alerts.length) return;
    var fired = [], now = nowMs();
    state.alerts.forEach(function (a) {
      if (!a.active) return;
      var inst = alertInstrument(a.symbol);
      if (!inst || !(inst.price > 0)) return;
      var hit = a.op === 'above' ? inst.price >= a.price : inst.price <= a.price;
      if (!hit) return;
      a.active = false;
      var rec = { id: 'alh-' + now + '-' + a.id, symbol: a.symbol, op: a.op, price: a.price, hit: inst.price, triggeredAt: istStamp(), triggeredTs: now };
      state.alertHistory.unshift(rec);
      fired.push(rec);
    });
    if (!fired.length) return;
    state.alerts = state.alerts.filter(function (a) { return a.active; });
    state.alertHistory = state.alertHistory.slice(0, 30);
    saveAlerts();
    alertsChanged();
    fired.forEach(function (rec) { alertListeners.forEach(function (fn) { try { fn(rec); } catch (e) {} }); });
  }
  function addAlert(symbol, op, price) {
    syncAlertsOwner();
    var inst = alertInstrument(symbol);
    price = Number(price);
    if (!inst) return { ok: false, error: 'Pick a valid symbol.' };
    if (op !== 'above' && op !== 'below') return { ok: false, error: 'Choose above or below.' };
    if (!(inst.price > 0)) return { ok: false, error: 'No live price for ' + inst.symbol + ' yet. Try again in a moment.' };
    if (!(price > 0)) return { ok: false, error: 'Enter a price above 0.' };
    price = Number(price.toFixed(2));
    if (op === 'above' && price <= inst.price) return { ok: false, error: inst.symbol + ' is already above ' + price.toFixed(2) + ' (now ' + inst.price.toFixed(2) + ').' };
    if (op === 'below' && price >= inst.price) return { ok: false, error: inst.symbol + ' is already below ' + price.toFixed(2) + ' (now ' + inst.price.toFixed(2) + ').' };
    if (state.alerts.length >= MAX_ALERTS) return { ok: false, error: 'You can keep up to ' + MAX_ALERTS + ' active alerts. Delete one to add another.' };
    if (state.alerts.some(function (a) { return a.symbol === inst.symbol && a.op === op && a.price === price; })) return { ok: false, error: 'You already have this alert.' };
    var now = nowMs();
    var al = { id: 'al-' + now + '-' + Math.random().toString(36).slice(2, 6), symbol: inst.symbol, op: op, price: price, active: true, createdAt: istStamp(), createdTs: now };
    state.alerts.unshift(al);
    saveAlerts();
    alertsChanged();
    return { ok: true, alert: al };
  }
  function removeAlert(id) {
    syncAlertsOwner();
    var n = state.alerts.length;
    state.alerts = state.alerts.filter(function (a) { return a.id !== id; });
    var removed = state.alerts.length !== n;
    if (removed) { saveAlerts(); alertsChanged(); }
    return removed;
  }
  function clearAlertHistory() {
    syncAlertsOwner();
    if (!state.alertHistory.length) return;
    state.alertHistory = [];
    saveAlerts();
    alertsChanged();
  }
  function alertsUnread() {                              // triggered alerts the header bell has not shown as read yet
    syncAlertsOwner();
    return state.alertHistory.filter(function (h) { return (h.triggeredTs || 0) > alertsSeenTs; }).length;
  }
  function markAlertsRead() {
    syncAlertsOwner();
    alertsSeenTs = nowMs();
    saveAlerts();
    alertsChanged();
  }

  /* === Market calendar (demo data, dates relative to today) ===
     F&O expiries follow NSE's Tuesday schedule. Earnings / dividends / IPOs are
     placeholders until the backend is wired. */
  function getCalendarEvents(daysAhead, daysBack) {      // window = [today - daysBack, today + daysAhead]; the month grid asks for whole months
    daysAhead = daysAhead || 21;
    daysBack = daysBack || 0;
    var today = new Date(dayStartUtc(istWallClockNow()));
    var start = today.getTime() - daysBack * 86400000;
    var end = today.getTime() + daysAhead * 86400000;
    var ev = [];
    function add(dayMs, type, title, detail, symbol) {
      if (dayMs < start || dayMs > end) return;
      var d = new Date(dayMs);
      ev.push({ dayMs: dayMs, type: type, title: title, detail: detail || '', symbol: symbol || null,
                key: d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0') });
    }
    function isHoliday(t) {
      var d = new Date(t);
      return (d.getUTCMonth() === 11 && d.getUTCDate() === 25) || (d.getUTCMonth() === 0 && d.getUTCDate() === 26);
    }
    function plusDays(n) {
      var t = today.getTime() + n * 86400000;
      while (!isWeekday(new Date(t)) || isHoliday(t)) t += 86400000;   // results/ex-dates fall on trading days
      return t;
    }
    // weekly expiries (every Tuesday) + monthly expiry (last Tuesday of the month)
    for (var i = -daysBack; i <= daysAhead; i++) {
      var t = today.getTime() + i * 86400000, d = new Date(t);
      if (d.getUTCDay() !== 2) continue;
      var next = new Date(t + 7 * 86400000);
      var monthly = next.getUTCMonth() !== d.getUTCMonth();
      add(t, 'expiry', monthly ? 'NIFTY monthly expiry' : 'NIFTY weekly expiry', monthly ? 'Last Tuesday · F&O series rollover' : 'Weekly options · 15:30 IST', 'NIFTY');
    }
    [['HCLTECH', 0, 'Q3 FY27 results'], ['AXISBANK', 1, 'Q3 FY27 results'],      // today / next trading day: the current week is never empty
     ['TCS', 2, 'Q3 FY27 results'], ['INFY', 4, 'Q3 FY27 results'], ['HDFCBANK', 6, 'Q3 FY27 results'],
     ['RELIANCE', 9, 'Q3 FY27 results'], ['ICICIBANK', 11, 'Q3 FY27 results'], ['SUNPHARMA', 13, 'Q3 FY27 results'], ['LT', 16, 'Q3 FY27 results']
    ].forEach(function (r) { add(plusDays(r[1]), 'earnings', r[0] + ' · ' + r[2], 'Board meeting · after market hours', r[0]); });
    add(plusDays(3), 'dividend', 'ITC ex-dividend', '₹7.50 per share · record date next day', 'ITC');
    add(plusDays(8), 'dividend', 'HINDUNILVR ex-dividend', '₹18.00 per share', 'HINDUNILVR');
    add(plusDays(5), 'ipo', 'Sample Tech Ltd IPO opens', 'Price band ₹210–221 · lot 67 shares');
    add(plusDays(7), 'ipo', 'Sample Tech Ltd IPO closes', 'Allotment on the next trading day');
    add(plusDays(12), 'ipo', 'Sample Tech Ltd lists on NSE', 'Listing at 10:00 IST');
    // fixed exchange holidays
    var y = today.getUTCFullYear();
    for (var yy = y - 1; yy <= y + 1; yy++) {
      [[yy, 0, 26, 'Republic Day'], [yy, 11, 25, 'Christmas']].forEach(function (h) {
        var hd = Date.UTC(h[0], h[1], h[2]);
        if (isWeekday(new Date(hd))) add(hd, 'holiday', 'Market closed · ' + h[3], 'NSE & BSE trading holiday');   // a weekend holiday changes nothing
      });
    }
    ev.sort(function (a, b) { return a.dayMs - b.dayMs; });
    return ev;
  }

  /* Subtle simulated live tick loop */
  var tickListeners = [];
  // In live mode (LEVERAGE_CONFIG.useMock === false) prices come from the backend,
  // so the random walk is skipped; the loop still fires alerts + listeners.
  var SIMULATE = !(global.LEVERAGE_CONFIG && global.LEVERAGE_CONFIG.useMock === false);
  setInterval(function () {
    if (SIMULATE) {
      INDICES.forEach(function (x) {
        var delta = (Math.random() - 0.49) * x.price * 0.00045;
        x.price = Number((x.price + delta).toFixed(2));
      });
      STOCKS.forEach(function (x) {
        var delta = (Math.random() - 0.49) * x.price * 0.0007;
        x.price = Number((x.price + delta).toFixed(2));
      });
    }
    checkAlerts();
    tickListeners.forEach(function (fn) { try { fn(); } catch (e) {} });
    if (SIMULATE) firePriceTick();
  }, 2800);

  /* Fast price channel: cheap in-place updates (ticker tape, index price, chart's last candle, watchlist rows).
     Live mode: live-feed.js calls _priceTick() on every socket tick that changed a price; listeners run at most every
     PRICE_TICK_MS so ~10 ticks/s never turn into ~10 re-renders/s. Heavy page renders stay on onTick (2.8 s). */
  var priceListeners = [], PRICE_TICK_MS = 250, priceTimer = null, priceLast = 0;
  function firePriceTick() {
    priceTimer = null; priceLast = Date.now();
    priceListeners.forEach(function (fn) { try { fn(); } catch (e) {} });
  }
  function schedulePriceTick() {
    if (priceTimer) return;
    priceTimer = setTimeout(firePriceTick, Math.max(0, PRICE_TICK_MS - (Date.now() - priceLast)));
  }

  global.LEVERAGE_DATA = {
    INDICES: INDICES,
    STOCKS: STOCKS,
    SECTORS: SECTORS,
    OPTIONS_SIGNALS: OPTIONS_SIGNALS,
    OPTION_CHAIN: OPTION_CHAIN,
    MUTUAL_FUNDS: MUTUAL_FUNDS,
    NEWS_ITEMS: NEWS_ITEMS,
    findInstrument: findInstrument,
    pctChange: pctChange,
    generateSeries: generateSeries,
    generateHistory: generateHistory,
    getPositionPnl: getPositionPnl,
    getTotalUnrealizedPnl: getTotalUnrealizedPnl,
    placeOrder: placeOrder,
    closePosition: closePosition,
    updateSlTp: updateSlTp,
    toggleWatchlist: toggleWatchlist,
    searchAll: searchAll,
    getTapeItems: getTapeItems,
    getUser: function () { return state.user; },
    setUser: function (u) { state.user = u; saveState(); },
    getBalance: function () { return state.balance; },
    getWatchlist: function () { return state.watchlist; },
    getPositions: function () { return state.positions; },
    getHistory: function () { return state.history; },
    updatePositionLevels: updatePositionLevels,
    getMarketStatus: getMarketStatus,
    clock: { now: nowMs, offset: function () { return clockOffsetMs; }, synced: function () { return clockSynced; }, set: setClock },
    getNextWeeklyExpiry: getNextWeeklyExpiry,
    getAlerts: function () { syncAlertsOwner(); return state.alerts; },
    getAlertHistory: function () { syncAlertsOwner(); return state.alertHistory; },
    addAlert: addAlert,
    removeAlert: removeAlert,
    clearAlertHistory: clearAlertHistory,
    alertsUnread: alertsUnread,
    markAlertsRead: markAlertsRead,
    alertLimit: MAX_ALERTS,
    fmtStamp: fmtStamp,
    isIndex: isIndex,
    onAlert: function (fn) { alertListeners.push(fn); },
    getCalendarEvents: getCalendarEvents,
    getAutoExecute: function () { return state.autoExecute; },
    setAutoExecute: function (v) { state.autoExecute = !!v; saveState(); },
    onTick: function (fn) { tickListeners.push(fn); },
    onPriceTick: function (fn) { priceListeners.push(fn); },
    _priceTick: schedulePriceTick
  };
})(window);
