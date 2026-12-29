// Âm lịch Việt Nam (GMT+7), theo thuật toán thiên văn của Hồ Ngọc Đức.
const TZ = 7;
const INT = Math.floor;
const DR = Math.PI / 180;

const CAN = ['Wood', 'Wood', 'Fire', 'Fire', 'Earth', 'Earth', 'Metal', 'Metal', 'Water', 'Water'];
const CHI = ['Rat', 'Buffalo', 'Tiger', 'Cat', 'Dragon', 'Snake', 'Horse', 'Goat', 'Monkey', 'Rooster', 'Dog', 'Pig'];
export const canChi = (year) => CAN[(year + 6) % 10] + ' ' + CHI[(year + 8) % 12];

// Số ngày Julius của một ngày dương (lịch Gregory).
function jdFromDate(d, m, y) {
  const a = INT((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  return d + INT((153 * mm + 2) / 5) + 365 * yy + INT(yy / 4) - INT(yy / 100) + INT(yy / 400) - 32045;
}

// Ngày (theo GMT+7) chứa điểm sóc thứ k kể từ 01/01/1900.
function newMoonDay(k) {
  const T = k / 1236.85, T2 = T * T, T3 = T2 * T;
  const M = 359.2242 + 29.10535608 * k - 0.0000333 * T2 - 0.00000347 * T3;
  const N = 306.0253 + 385.81691806 * k + 0.0107306 * T2 + 0.00001236 * T3;
  const F = 21.2964 + 390.67050646 * k - 0.0016528 * T2 - 0.00000239 * T3;
  const sin = (x) => Math.sin(x * DR);
  const mean = 2415020.75933 + 29.53058868 * k + 0.0001178 * T2 - 0.000000155 * T3
    + 0.00033 * sin(166.56 + 132.87 * T - 0.009173 * T2);
  const c = (0.1734 - 0.000393 * T) * sin(M) + 0.0021 * sin(2 * M)
    - 0.4068 * sin(N) + 0.0161 * sin(2 * N) - 0.0004 * sin(3 * N)
    + 0.0104 * sin(2 * F) - 0.0051 * sin(M + N) - 0.0074 * sin(M - N)
    + 0.0004 * sin(2 * F + M) - 0.0004 * sin(2 * F - M) - 0.0006 * sin(2 * F + N)
    + 0.0010 * sin(2 * F - N) + 0.0005 * sin(2 * N + M);
  const dt = T < -11
    ? 0.001 + 0.000839 * T + 0.0002261 * T2 - 0.00000845 * T3 - 0.000000081 * T * T3
    : -0.000278 + 0.000265 * T + 0.000262 * T2;
  return INT(mean + c - dt + 0.5 + TZ / 24);
}

// Cung hoàng đạo (0..11) của Mặt Trời lúc 0 giờ GMT+7 của ngày jdn.
function sunSector(jdn) {
  const T = (jdn - 0.5 - TZ / 24 - 2451545) / 36525, T2 = T * T;
  const M = (357.52910 + 35999.05030 * T - 0.0001559 * T2 - 0.00000048 * T * T2) * DR;
  const L = 280.46645 + 36000.76983 * T + 0.0003032 * T2
    + (1.914600 - 0.004817 * T - 0.000014 * T2) * Math.sin(M)
    + (0.019993 - 0.000101 * T) * Math.sin(2 * M) + 0.000290 * Math.sin(3 * M);
  return INT((((L % 360) + 360) % 360) / 30);
}

// Ngày bắt đầu tháng 11 âm (tháng chứa đông chí) của năm y.
function month11Start(y) {
  const k = INT((jdFromDate(31, 12, y) - 2415021) / 29.530588853);
  const nm = newMoonDay(k);
  return sunSector(nm) >= 9 ? newMoonDay(k - 1) : nm;
}

// Vị trí tháng nhuận sau tháng 11: tháng đầu tiên không có trung khí.
function leapOffset(a11) {
  const k = INT(0.5 + (a11 - 2415021.076998695) / 29.530588853);
  let i = 1, last, arc = sunSector(newMoonDay(k + 1));
  do { last = arc; i++; arc = sunSector(newMoonDay(k + i)); } while (arc !== last && i < 14);
  return i - 1;
}

/** Dương -> âm: { day, month, year, leap } */
export function toLunar(d, m, y) {
  const jd = jdFromDate(d, m, y);
  // Lùi tới khi tháng bắt đầu không muộn hơn ngày đang xét (07/05/2054 phải lùi hai lần).
  let k = INT((jd - 2415021.076998695) / 29.530588853) + 1;
  let start = newMoonDay(k);
  while (start > jd) start = newMoonDay(--k);
  let a11 = month11Start(y), b11, year;
  if (a11 >= start) { year = y; b11 = a11; a11 = month11Start(y - 1); }
  else { year = y + 1; b11 = month11Start(y + 1); }
  const diff = INT((start - a11) / 29);
  let month = diff + 11, leap = false;
  if (b11 - a11 > 365) {
    const off = leapOffset(a11);
    if (diff >= off) { month = diff + 10; leap = diff === off; }
  }
  if (month > 12) month -= 12;
  if (month >= 11 && diff < 4) year--;
  return { day: jd - start + 1, month, year, leap };
}
