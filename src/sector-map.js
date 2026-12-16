/**
 * Sector taxonomy. NSE's industry for each stock (data/sectors.tsv and data/nifty500.tsv,
 * refreshed daily) is mapped to the sector the app shows; a curated override list splits NSE's broad
 * groups (Financial Services, Capital Goods) into the groups traders rotate between,
 * and pulls the technology names into six sub-sectors. Pure data, no I/O.
 */

/** Technology sub-sectors, in display order. Their union is the "Technology" aggregate. */
export const TECH_SECTORS = ['IT Services', 'Software & ER&D', 'Internet Platforms',
  'Fintech & Market Platforms', 'Electronics & EMS', 'Telecom'];
export const TECH_GROUP = 'Technology';
export const UNCLASSIFIED = 'Unclassified';

/** NSE industry -> sector, for stocks without an override. Unlisted industries keep their own name. */
export const INDUSTRY_SECTOR = {
  'Automobile and Auto Components': 'Auto',
  'Fast Moving Consumer Goods': 'FMCG',
  'Financial Services': 'Financials',
  'Information Technology': 'IT Services',
  'Oil Gas & Consumable Fuels': 'Oil & Gas',
  'Services': 'Transport & Logistics',
  'Telecommunication': 'Telecom',
  'Textiles': 'Textiles & Apparel',
  'Media Entertainment & Publication': 'Media',
};

/**
 * Curated membership for sectors that differ from NSE's industry. The first symbols of
 * each list are F&O stocks; then (from `// Nifty 500`) Nifty 500 members that are not in
 * F&O; then (from `// NSE`) liquid NSE stocks outside both that NSE gives no industry.
 */
const CURATED = {
  'IT Services': ['TCS', 'INFY', 'HCLTECH', 'WIPRO', 'TECHM', 'LTM', 'MPHASIS', 'COFORGE', 'PERSISTENT', 'SAGILITY',
    // Nifty 500
    'FSL', 'ECLERX'],
  'Software & ER&D': ['OFSS', 'KPITTECH', 'TATAELXSI',
    // Nifty 500
    'CYIENT', 'LTTS', 'TATATECH', 'INTELLECT'],
  'Internet Platforms': ['ETERNAL', 'SWIGGY', 'NYKAA', 'NAUKRI', 'DELHIVERY',
    // Nifty 500
    'AFFLE', 'CARTRADE', 'FIRSTCRY', 'INDIAMART', 'MEESHO', 'PWL', 'TBOTEK', 'URBANCO'],
  'Fintech & Market Platforms': ['PAYTM', 'POLICYBZR', 'ANGELONE', 'BSE', 'CDSL', 'MCX', 'CAMS', 'KFINTECH', 'IEX',
    // Nifty 500
    'GROWW', 'PINELABS', 'CHOICEIN', 'CRISIL'],
  'Electronics & EMS': ['DIXON', 'KAYNES', 'SYRMA', 'AMBER', 'PGEL',
    // Nifty 500
    'CPPLUS', 'NETWEB'],
  'Telecom': ['BHARTIARTL', 'IDEA', 'INDUSTOWER'],
  'Auto': ['ASHOKLEY',
    // Nifty 500
    'ESCORTS', 'TMCV',
    // NSE
    'ROLEXRINGS'],
  'Chemicals': [
    // Nifty 500
    'GODREJIND'],
  'Consumer Services': [
    // Nifty 500
    'IGIL'],
  'Defence': ['BEL', 'BDL', 'HAL', 'MAZDOCK', 'COCHINSHIP', 'DATAPATTNS', 'SOLARINDS',
    // Nifty 500
    'AZAD', 'BEML', 'GRSE', 'HBLENGINE', 'MTARTECH', 'PTCIL', 'ZENTEC'],
  'Insurance & Wealth': ['HDFCLIFE', 'ICICIGI', 'ICICILIFE', 'LICI', 'SBILIFE', 'MFSL', 'HDFCAMC', 'NAM-INDIA', '360ONE',
    'ANANDRATHI', 'MOTILALOFS',
    // Nifty 500
    'ABSLAMC', 'AIIL', 'BAJAJHLDNG', 'CANHLIFE', 'GICRE', 'ICICIAMC', 'JMFINANCIL', 'NIACL', 'NUVAMA', 'STARHEALTH',
    'TATAINVEST', 'UTIAMC'],
  'Metals & Mining': [
    // Nifty 500
    'GALLANTT', 'GPIL', 'MMTC', 'SHYAMMETL'],
  'NBFC & Lenders': ['ABCAPITAL', 'BAJAJFINSV', 'BAJFINANCE', 'CHOLAFIN', 'JIOFIN', 'LICHSGFIN', 'LTF', 'MANAPPURAM',
    'MUTHOOTFIN', 'PNBHOUSING', 'SBICARD', 'SHRIRAMFIN', 'IREDA', 'IRFC', 'PFC', 'RECLTD',
    // Nifty 500
    'AADHARHFC', 'AAVAS', 'APTUS', 'BAJAJHFL', 'CANFINHOME', 'CGCL', 'CHOLAHLDNG', 'CREDITACC', 'FIVESTAR', 'HDBFS',
    'HOMEFIRST', 'HUDCO', 'IFCI', 'IIFL', 'M&MFIN', 'PIRAMALFIN', 'POONAWALLA', 'SAMMAANCAP', 'SUNDARMFIN', 'TATACAP',
    // NSE
    'TFCILTD'],
  'Healthcare': [
    // NSE
    'ALIVUS'],
  'Oil & Gas': [
    // Nifty 500
    'CMPDI'],
  'Private Banks': ['AUBANK', 'AXISBANK', 'BANDHANBNK', 'CUB', 'FEDERALBNK', 'HDFCBANK', 'ICICIBANK', 'IDFCFIRSTB',
    'INDUSINDBK', 'KARURVYSYA', 'KOTAKBANK', 'RBLBANK', 'UJJIVANSFB', 'YESBANK',
    // Nifty 500
    'J&KBANK'],
  'PSU Banks': ['BANKBARODA', 'BANKINDIA', 'CANBK', 'INDIANB', 'MAHABANK', 'PNB', 'SBIN', 'UNIONBANK',
    // Nifty 500
    'CENTRALBK', 'IDBI', 'IOB', 'UCOBANK'],
  'Realty': [
    // NSE
    'AGIIL'],
  'Renewables Equipment': ['INOXWIND', 'PREMIERENE', 'SUZLON', 'WAAREEENER',
    // Nifty 500
    'EMMVEE'],
};

/** Curated sectors that differ from NSE's industry. Keyed by NSE symbol. */
export const SECTOR_OVERRIDES = Object.fromEntries(
  Object.entries(CURATED).flatMap(([sector, symbols]) => symbols.map((sym) => [sym, sector])),
);

/** Upstox instrument key of each sector's benchmark index (sectors without one are absent). */
export const SECTOR_INDEX = {
  'IT Services': 'NSE_INDEX|Nifty IT',
  'Software & ER&D': 'NSE_INDEX|Nifty IT',
  'Internet Platforms': 'NSE_INDEX|NIFTY IND DIGITAL',
  'Fintech & Market Platforms': 'NSE_INDEX|Nifty Capital Mkt',
  [TECH_GROUP]: 'NSE_INDEX|NIFTY IND DIGITAL',
  'Private Banks': 'NSE_INDEX|Nifty Pvt Bank',
  'PSU Banks': 'NSE_INDEX|Nifty PSU Bank',
  'NBFC & Lenders': 'NSE_INDEX|Nifty FinSerExBnk',
  'Auto': 'NSE_INDEX|Nifty Auto',
  'Healthcare': 'NSE_INDEX|NIFTY HEALTHCARE',
  'FMCG': 'NSE_INDEX|Nifty FMCG',
  'Metals & Mining': 'NSE_INDEX|Nifty Metal',
  'Oil & Gas': 'NSE_INDEX|NIFTY OIL AND GAS',
  'Power': 'NSE_INDEX|Nifty Energy',
  'Realty': 'NSE_INDEX|Nifty Realty',
  'Chemicals': 'NSE_INDEX|Nifty Chemicals',
  'Defence': 'NSE_INDEX|Nifty Ind Defence',
  'Construction': 'NSE_INDEX|Nifty Infra',
  'Transport & Logistics': 'NSE_INDEX|Nifty InfraLog',
};

/** The distinct index keys to download. */
export const indexKeys = () => [...new Set(Object.values(SECTOR_INDEX))];

/** Display name of an index key: 'NSE_INDEX|Nifty IT' -> 'Nifty IT'. */
export const indexName = (key) => key.split('|')[1];

/**
 * The sector for one stock: curated override, else the mapped NSE industry, else the
 * industry itself, else Unclassified.
 * @param {string} sym
 * @param {string|undefined} industry
 */
export function resolveSector(sym, industry) {
  return SECTOR_OVERRIDES[sym] || INDUSTRY_SECTOR[industry] || industry || UNCLASSIFIED;
}

/**
 * Builds a lookup from industry rows ({sym, isin, industry}): by symbol first, then by
 * the ISIN in the stock's instrument key (catches renamed symbols such as LTIM -> LTM).
 * @param {{sym:string, isin:string, industry:string}[]} rows
 * @returns {(stock: {sym:string, key?:string}) => string|undefined}
 */
export function industryLookup(rows) {
  const bySym = new Map();
  const byIsin = new Map();
  for (const row of rows) {
    bySym.set(row.sym, row.industry);
    if (row.isin) byIsin.set(row.isin, row.industry);
  }
  return (stock) => bySym.get(stock.sym) ?? byIsin.get(isinOf(stock.key));
}

/** 'NSE_EQ|INE467B01029' -> 'INE467B01029'. */
export const isinOf = (key) => String(key || '').split('|')[1] || '';

/**
 * Sectors in display order for filters: tech sub-sectors first (fixed order), then the
 * rest A-Z, with Unclassified last.
 * @param {string[]} names
 */
export function sortSectorNames(names) {
  const unique = [...new Set(names)];
  const tech = TECH_SECTORS.filter((name) => unique.includes(name));
  const rest = unique.filter((name) => !TECH_SECTORS.includes(name) && name !== UNCLASSIFIED).sort((a, b) => a.localeCompare(b));
  return [...tech, ...rest, ...(unique.includes(UNCLASSIFIED) ? [UNCLASSIFIED] : [])];
}
