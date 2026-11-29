export const PRIMARY_CURRENCY = 'INR';

export function formatCurrency(amount: number, currency: string = PRIMARY_CURRENCY): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const code = (currency || PRIMARY_CURRENCY).toUpperCase();
  if (code === 'INR') {
    return `₹${safe.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  return `${code} ${safe.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
