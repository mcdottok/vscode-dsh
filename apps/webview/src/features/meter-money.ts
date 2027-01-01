export function money(amount: number, currency: string, decimals: number, locale: string): string {
  const places = amount > 0 && amount < 10 ** -decimals ? decimals + 2 : decimals
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 0,
    maximumFractionDigits: places,
  }).format(amount)
}
