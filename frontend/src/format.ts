const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/** All prices are USD cents on the wire; format at the edge only. */
export const formatUsd = (cents: number) => usd.format(cents / 100);
