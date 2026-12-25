/** The six digits in whatever was typed or pasted: "123 456", or full-width digits from a Chinese keyboard. */
export const digits = text => text.normalize('NFKC').replace(/\D/g, '').slice(0, 6);
