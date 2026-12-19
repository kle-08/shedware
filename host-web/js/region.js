// What a fresh OS takes from the browser the first time it is opened: the language (the first of the
// browser's languages the OS speaks, else English) and the owner's region (locale, time zone, country and its
// currency). Nothing is asked and nothing leaves the device: these come from the browser's own settings, not
// from a location. The owner can change both in Settings; builds and the master read the region so an app
// stops guessing a currency or a time zone from the language.

// A country's currency, for the countries a personal OS meets most. Anything else: the owner sets it.
const CURRENCY = {
  US: "USD",
  CA: "CAD",
  MX: "MXN",
  BR: "BRL",
  AR: "ARS",
  CL: "CLP",
  CO: "COP",
  PE: "PEN",
  GB: "GBP",
  IE: "EUR",
  FR: "EUR",
  DE: "EUR",
  ES: "EUR",
  IT: "EUR",
  PT: "EUR",
  NL: "EUR",
  BE: "EUR",
  AT: "EUR",
  FI: "EUR",
  GR: "EUR",
  LU: "EUR",
  SK: "EUR",
  SI: "EUR",
  EE: "EUR",
  LV: "EUR",
  LT: "EUR",
  HR: "EUR",
  MT: "EUR",
  CY: "EUR",
  CH: "CHF",
  SE: "SEK",
  NO: "NOK",
  DK: "DKK",
  PL: "PLN",
  CZ: "CZK",
  HU: "HUF",
  RO: "RON",
  BG: "BGN",
  UA: "UAH",
  TR: "TRY",
  RU: "RUB",
  IL: "ILS",
  AE: "AED",
  SA: "SAR",
  EG: "EGP",
  ZA: "ZAR",
  NG: "NGN",
  KE: "KES",
  MA: "MAD",
  IN: "INR",
  PK: "PKR",
  BD: "BDT",
  LK: "LKR",
  NP: "NPR",
  CN: "CNY",
  HK: "HKD",
  TW: "TWD",
  JP: "JPY",
  KR: "KRW",
  MN: "MNT",
  VN: "VND",
  TH: "THB",
  MY: "MYR",
  SG: "SGD",
  ID: "IDR",
  PH: "PHP",
  KH: "KHR",
  LA: "LAK",
  MM: "MMK",
  AU: "AUD",
  NZ: "NZD",
};

/**
 * The region the browser is set to. `country` is the locale's region part (en-US → US), or the most likely one
 * for its language when the locale has none (en → US); the owner corrects it in Settings.
 * @param {{locale?:string, timeZone?:string}} [given] for tests: what the browser would say
 * @returns {{locale:string, timeZone:string, country:string, currency:string, from:"browser"}}
 */
export const browserRegion = (given = {}) => {
  let locale = given.locale || "";
  let timeZone = given.timeZone || "";
  try {
    const o = Intl.DateTimeFormat().resolvedOptions();
    locale = locale || globalThis.navigator?.language || o.locale || "";
    timeZone = timeZone || o.timeZone || "";
  } catch {
    /* no Intl: leave them empty */
  }
  let country = "";
  try {
    country = (new Intl.Locale(locale).maximize().region || "").toUpperCase();
  } catch {
    const m = /-([A-Za-z]{2})\b/.exec(locale);
    country = m ? m[1].toUpperCase() : "";
  }
  return { locale, timeZone, country, currency: CURRENCY[country] || "", from: "browser" };
};
