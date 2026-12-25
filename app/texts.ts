/** The texts of the app's page. The emails, the theme block and opentrust.it have their own. */
const en = {
  status: "Status",
  average: (score: string) => `Average score: ${score} out of 5, hidden reviews included`,
  collected: (total: number, hidden: number) => `Reviews collected: ${total}${hidden ? `, ${hidden} hidden` : ""}`,
  orders: (count: number) => `Orders received in the last 30 days: ${count}`,

  reviews: "Reviews",
  none: "No reviews yet. They will appear here as soon as customers write them.",
  advice:
    "Hide a review for offensive language or advertising, not for a negative opinion. A hidden review disappears from your store and from opentrust.it.",
  sortBy: "Sort by",
  sorts: { newest: "Newest first", oldest: "Oldest first", highest: "Highest score", lowest: "Lowest score" },
  stars: (score: number) => `${score} out of 5 stars`,
  emailRemoved: "Removed",
  hidden: "Hidden",
  hide: "Hide",
  show: "Show",
  hideLabel: (score: number, date: string, email: string) => `Hide the ${score}-star review of ${date} by ${email}`,
  showLabel: (score: number, date: string, email: string) => `Show the ${score}-star review of ${date} by ${email}`,
  nowHidden: "Review hidden",
  nowShown: "Review shown",
  notChanged: "The review was not changed. Try again, or reload the page.",
  previous: "Previous",
  next: "Next",
  page: (page: number, pages: number) => `Page ${page} of ${pages}`,

  details: "Store details shown to customers",
  name: "Store name",
  email: "Store email",
  address: "Store address",
  addressHelp: "For example myshop.com",
  days: "Days to wait before asking for a review",
  daysHelp: "Counted from the order, from 3 to 90",
  save: "Save",
  saved: "Saved",
  errors: {
    shown_name: "Enter a name of up to 60 characters, without links, < or >",
    shown_email: "Enter a valid email address",
    shown_shop: "Enter a valid domain, for example myshop.com",
    review_delay_days: "Enter a whole number of days from 3 to 90",
  },

  theme: "Show reviews on your store",
  themeHelp: 'Add the "Reviews classic" block to your theme. It appears as soon as you receive your first review.',
  openEditor: "Open theme editor",
};

const it: typeof en = {
  status: "Stato",
  average: (score) => `Voto medio: ${score} su 5, comprese le recensioni nascoste`,
  collected: (total, hidden) => `Recensioni raccolte: ${total}${hidden ? `, ${hidden} ${hidden === 1 ? "nascosta" : "nascoste"}` : ""}`,
  orders: (count) => `Ordini ricevuti negli ultimi 30 giorni: ${count}`,

  reviews: "Recensioni",
  none: "Non ci sono ancora recensioni. Compariranno qui appena i clienti le scriveranno.",
  advice:
    "Nascondi una recensione se è offensiva o pubblicitaria, non perché è negativa. Una recensione nascosta sparisce dal tuo negozio e da opentrust.it.",
  sortBy: "Ordina per",
  sorts: { newest: "Più recenti", oldest: "Meno recenti", highest: "Voto più alto", lowest: "Voto più basso" },
  stars: (score) => `${score} ${score === 1 ? "stella" : "stelle"} su 5`,
  emailRemoved: "Email rimossa",
  hidden: "Nascosta",
  hide: "Nascondi",
  show: "Mostra",
  hideLabel: (score, date, email) => `Nascondi la recensione da ${score} ${score === 1 ? "stella" : "stelle"} del ${date}, ${email}`,
  showLabel: (score, date, email) => `Mostra la recensione da ${score} ${score === 1 ? "stella" : "stelle"} del ${date}, ${email}`,
  nowHidden: "Recensione nascosta",
  nowShown: "Recensione di nuovo visibile",
  notChanged: "La recensione non è stata modificata. Riprova o ricarica la pagina.",
  previous: "Precedente",
  next: "Successiva",
  page: (page, pages) => `Pagina ${page} di ${pages}`,

  details: "Dati del negozio mostrati ai clienti",
  name: "Nome del negozio",
  email: "Email del negozio",
  address: "Sito del negozio",
  addressHelp: "Per esempio mionegozio.com",
  days: "Giorni da aspettare prima di chiedere una recensione",
  daysHelp: "Contati dall'ordine, da 3 a 90",
  save: "Salva",
  saved: "Salvato",
  errors: {
    shown_name: "Scrivi un nome di massimo 60 caratteri, senza link, < o >",
    shown_email: "Scrivi un indirizzo email valido",
    shown_shop: "Scrivi un dominio valido, per esempio mionegozio.com",
    review_delay_days: "Scrivi un numero intero di giorni, da 3 a 90",
  },

  theme: "Mostra le recensioni nel tuo negozio",
  themeHelp: 'Aggiungi il blocco "Recensioni dei clienti" al tuo tema. Comparirà appena ricevi la prima recensione.',
  openEditor: "Apri l'editor del tema",
};

export const TEXTS = { en, it };

/** Shopify writes the language of the merchant's admin in the address: "it", "it-IT", "en"... */
export const languageOf = (address: URLSearchParams): keyof typeof TEXTS => (/^it\b/i.test(address.get("locale") ?? "") ? "it" : "en");
