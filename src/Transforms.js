const Transforms = (() => {
  const months = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7,
    aug: 8, agu: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, des: 12,
  };
  const offsets = { 'Asia/Jakarta': '+07:00', 'Asia/Makassar': '+08:00', 'Asia/Jayapura': '+09:00' };
  const defaultCurrencies = { IDR: 0, USD: 2, SGD: 2, MYR: 2 };
  const trim = (value) => String(value ?? '').trim();

  function maskStart(value) {
    const end = value.length - 4;
    if (end < 2 || !/^[0-9]{4}$/.test(value.slice(end))) return -1;
    let start = end;
    while (start > 0 && '*∗•'.includes(value.charAt(start - 1))) start--;
    return end - start >= 2 ? start : -1;
  }

  function currency(value) {
    const code = trim(value).toUpperCase();
    return code === 'RP' ? 'IDR' : /^[A-Z]{3}$/.test(code) ? code : null;
  }

  function decimalFromLocale(value, decimalMark, groupingMark) {
    const [whole, fraction, extra] = value.split(decimalMark);
    if (extra !== undefined || (fraction !== undefined && !/^[0-9]+$/.test(fraction))) return null;
    const groups = whole.split(groupingMark);
    if (!/^[0-9]+$/.test(groups[0]) ||
        (groups.length > 1 && (groups[0].length > 3 || !groups.slice(1).every((group) => /^[0-9]{3}$/.test(group))))) {
      return null;
    }
    return groups.join('') + (fraction === undefined ? '' : '.' + fraction);
  }

  function amountId(value, options = {}) {
    const text = trim(value).replace(/^(?:IDR|Rp) */i, '').replace(/ /g, '');
    if (!options.currency || options.currency === 'IDR') return decimalFromLocale(text, ',', '.');
    // A foreign amount in an Indonesian email may retain its original decimal separator.
    const decimalMark = text.lastIndexOf(',') > text.lastIndexOf('.') ? ',' : '.';
    return decimalFromLocale(text, decimalMark, decimalMark === ',' ? '.' : ',');
  }

  function amountEn(value) {
    return decimalFromLocale(trim(value).replace(/^(?:IDR|Rp) */i, '').replace(/ /g, ''), '.', ',');
  }

  function currencyUnits(code, currencies = defaultCurrencies) {
    if (!Object.prototype.hasOwnProperty.call(currencies, code)) return null;
    const entry = currencies[code];
    const units = typeof entry === 'number' ? entry : entry?.minor_units;
    return Number.isInteger(units) && units >= 0 && units <= 4 ? units : null;
  }

  function toMinorUnits(decimal, units) {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(decimal ?? '');
    if (!match || !Number.isInteger(units) || units < 0 || units > 4) return null;
    const fraction = match[2] ?? '';
    const minor = Number(match[1] + fraction.padEnd(units, '0').slice(0, units));
    const rounded = minor + (Number(fraction.charAt(units)) >= 5 ? 1 : 0);
    return Number.isSafeInteger(rounded) ? rounded : null;
  }

  function parseManualAmount(value, code, currencies) {
    const units = currencyUnits(code, currencies);
    const input = trim(value).replace(/^(?:IDR|Rp) */i, '').replace(/ /g, '').toLowerCase();
    const shorthand = /^([0-9]+)(?:[.,]([0-9]+))?(k|rb|jt)$/.exec(input);
    let decimal;
    if (shorthand) {
      const [, whole, fraction = '', suffix] = shorthand;
      const shift = suffix === 'jt' ? 6 : 3;
      const digits = whole + fraction.padEnd(shift, '0');
      const splitAt = whole.length + shift;
      decimal = digits.slice(0, splitAt) + (digits.length > splitAt ? '.' + digits.slice(splitAt) : '');
    } else {
      decimal = amountId(input, { currency: code });
    }
    const minor = toMinorUnits(decimal, units);
    return minor > 0 ? minor : null;
  }

  function timestamp(year, month, day, clock, tz) {
    const time = /^(\d{2}):(\d{2}):(\d{2})$/.exec(clock);
    if (!time || !offsets[tz] || year < 1000 || month < 1 || month > 12 || day < 1) return null;
    const [hours, minutes, seconds] = time.slice(1).map(Number);
    const monthDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (day > monthDays || hours > 23 || minutes > 59 || seconds > 59) return null;
    return year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0') +
      'T' + clock + offsets[tz];
  }

  function dateIdMonth(value, options = {}) {
    const text = (Array.isArray(value) ? value.join(' ') : trim(value)).replace(/\s+/g, ' ');
    const match = /^(\d{1,2}) ([a-z]{3}) (\d{4}) (\d{2}:\d{2}:\d{2})(?: WIB)?$/i.exec(text);
    if (!match) return null;
    const month = months[match[2].toLowerCase()];
    return month ? timestamp(Number(match[3]), month, Number(match[1]), match[4], options.tz ?? 'Asia/Jakarta') : null;
  }

  function dateDmy(value, options = {}) {
    const text = (Array.isArray(value) ? value.join(' ') : trim(value)).replace(/\s+/g, ' ');
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{2}:\d{2}:\d{2})(?: WIB)?$/i.exec(text);
    return match
      ? timestamp(Number(match[3]), Number(match[2]), Number(match[1]), match[4], options.tz ?? 'Asia/Jakarta')
      : dateIdMonth(text, options);
  }

  function stripMaskedSuffix(value) {
    const text = trim(value);
    const start = maskStart(text);
    return start < 0 ? text : text.slice(0, start).trim();
  }

  function stripPhoneSuffix(value) {
    return trim(value).replace(/ \+[0-9]{7,} [A-Z]{2}$/i, '').trim();
  }

  function splitRecipient(value) {
    const head = trim(value).split(' - ', 1)[0].replace(/([A-Za-z])(?=Bank\b)/g, '$1 ');
    const bank = / Bank /i.exec(head);
    const end = bank ? bank.index : head.lastIndexOf(' ');
    const name = end < 0 ? head : head.slice(0, end);
    return name.replace(/ [0-9]{4,}$/, '').trim();
  }

  function isOwner(value, ownerNames, requireMask = false) {
    const text = trim(value).replace(/\s+/g, ' ');
    const start = requireMask ? maskStart(text) : text.length;
    if (start < 0) return false;
    const name = text.slice(0, start).trim().toLowerCase();
    const names = Array.isArray(ownerNames) ? ownerNames : String(ownerNames ?? '').split(',');
    return !!name && names.some((owner) => trim(owner).replace(/\s+/g, ' ').toLowerCase() === name);
  }

  const named = Object.freeze({
    amount_id: amountId, amount_en: amountEn, date_id_month: dateIdMonth, date_dmy: dateDmy,
    strip_masked_suffix: stripMaskedSuffix, strip_phone_suffix: stripPhoneSuffix,
    split_recipient: splitRecipient, trim, currency,
  });
  return { named, isOwner, currencyUnits, toMinorUnits, parseManualAmount };
})();

if (typeof module !== 'undefined') module.exports = Transforms;
