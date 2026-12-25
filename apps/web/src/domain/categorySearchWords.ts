import type { Lang } from '@/i18n';

// a family's words keep its whole group in view, as a hit on the family's own name does; the rows keep their own names
const WORDS: Readonly<Record<string, Readonly<Record<Lang, readonly string[]>>>> = {
  debt: { en: ['loan', 'debt'], nl: ['lening', 'schuld', 'krediet'], tr: ['kredi', 'borç'] },
  loanRepayment: { en: ['repay', 'repayment', 'instalment'], nl: ['aflossing', 'aflossen', 'termijn'], tr: ['geri ödeme', 'taksit'] },
  transfer: { en: ['transfer', 'move', 'own account'], nl: ['overboeking', 'overmaken', 'verplaatsen', 'eigen rekening'], tr: ['havale', 'eft', 'virman', 'aktarım', 'kendi hesabım'] },
  cashWithdraw: { en: ['cash', 'atm', 'withdrawal'], nl: ['contant', 'geldautomaat', 'pinautomaat', 'opnemen'], tr: ['nakit', 'atm', 'bankamatik', 'para çekme'] },
  cashDeposit: { en: ['cash', 'deposit'], nl: ['contant', 'storten'], tr: ['nakit', 'para yatırma'] },
  saving: { en: ['savings', 'save', 'set aside', 'pot'], nl: ['sparen', 'spaargeld', 'spaarrekening', 'opzij'], tr: ['birikim', 'tasarruf', 'kenara'] },
  investment: { en: ['invest', 'stocks', 'shares', 'broker'], nl: ['beleggen', 'belegging', 'aandelen', 'investering'], tr: ['yatırım', 'hisse', 'borsa', 'fon'] },
  reimbursement: { en: ['refund', 'reimbursement', 'pay back', 'paid back', 'payback'], nl: ['terugbetaling', 'terugbetalen', 'terugbetaald', 'tikkie', 'vergoeding', 'declaratie'], tr: ['iade', 'geri ödeme', 'masraf'] },
  funding: { en: ['joint account', 'shared account'], nl: ['gezamenlijke rekening', 'en/of-rekening'], tr: ['ortak hesap'] },
};

/** the query (already lower-cased) starts one of the category's other words, or a word inside one of them */
export function searchWordHit(catId: string, lang: Lang, query: string): boolean {
  if (!query) return false;
  const words = WORDS[catId]?.[lang] ?? [];
  return words.some((word) => word.startsWith(query) || word.includes(` ${query}`));
}
