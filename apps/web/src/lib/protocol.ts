// the apps and the API deploy on their own cadence: the client compares both directions BEFORE syncing
// and says which side must update; bump CLIENT_PROTOCOL and the server's ApiProtocol.Version together
// on any contract change, MinClient/MIN_SERVER_PROTOCOL only when the change is INCOMPATIBLE
// v2 (#148 r3): the txSeen entity rides the push — a v1 server rejects it
// v3 (#546): the family default accounts retire — a v2 client re-mints
// them every boot and links bare movements onto them, undoing the retire;
// v3 (#494/#504) too: a v2 client leaves the plan's one-offs out of its sums
// and breaks on an event subject in the cover list
// v4 (#557): a plan subject's row holds the period's own funding, what rolled
// over is derived on top — a v3 client reads the row as the whole and hands
// the rolled-over money out a second time
// v5 (#606): a space this device holds nothing of is taken as the server's rows, in pages
// v6 (#630): a receipt's photo and invoices are receiptFile rows, the receipt names them
// v8: a bank behind an aggregator is fetched by the relay alone — a v7 client spends the bank's daily budget itself
// v9 (#727): an event lives in a scope of its own that its spaces reach; (#238): a merged account reads as the one
// it went into and an account takes its rows from one primary connection — a v8 client shows both twice
// v10: a receipt keeps the reader's answer per line, one for every space — a v9 client writes the answers by name
// again, where no app reads them, and asks a route the server no longer has
// v11 (#752): the app names its protocol on every request and the server's sync routes check it — a v10 client synced
// when its own question got no answer, and an outdated one then skipped rows of kinds it did not know
// v12 (#795): a shop connection that was disconnected stays as an ended record with its receipts — a v11 client shows
// it as connected and, where it still holds the sign-in, goes on importing
// v13 (#793): a hand-kept account's balance is its opening plus its own rows — a v12 client still moves a stored total
// that nothing reads, and shows that total
// v14 (#799): an amount is kept in the minor units of its own currency — a v13 client writes hundredths for every
// currency and reads a yen or dinar amount a hundred times or a tenth of what it is
// v15 (#797): the server answers a spent share "later" (429) or "never as it is" (413) in one shape — a v14 client reads
// the first as the server's general pause and stops pulling too, and after the second for a new space takes the
// refused pull that follows as being removed from it, and erases the space from the device
// v16 (#797): a receipt's total or a line's price may be missing, and one that was worked out says so — a v15 client
// reads a missing figure as nothing owed, matches and files by it, and shows a worked-out one as printed
// v17 (#804): a reimbursement between two currencies holds an amount for each payment — a v16 client rewrites a
// payment's links without the second amount and reads the first as both payments', in two currencies
// v18 (#804): a recurring cost, an event's estimate and a shared payment's receipts name their own currency, and a
// payment's row on an account kept in another currency is in that account's — a v17 client reads each as the space's
// or the payment's money and writes it back so
// v19 (#820): the entry munni makes on a hand-kept account for a payment has an id of the payment and the account — a
// v18 client makes it under the payment's id alone, where two spaces that name accounts of their own overwrite each other.
// (#804) an account names one currency for good, and a payment its bank states none for is kept in its account's
// v20 (#829): every sync answer names the database it comes from, and a database put back from a backup is another
// one — a v19 client keeps its place in the one it knew, skips what the put-back server holds and erases what that
// server no longer lists
// v21 (#841): a graph is a row of its own and its ticks are kept one by one, as are those of "All expenses" — a v20
// client reads the lists those rows replaced as empty and shows no graph; when it makes one it writes a list again,
// which the updated devices take for the newest list and drop every graph nobody edited since
// v22 (#865): six picks of a space (the accounts and set-asides of safe to spend, the pools of planning and goals,
// the balance band, the main categories switched off) are kept member by member — a v21 client reads the lists they
// replaced as "never picked" and, saving one, writes a whole list again that nobody reads. (#858) what a space files
// a receipt line under is a row of a kind a v21 client skips for good
// v23 (#874): seven more answers are kept member by member (a plan's money for unplanned rows, a Splitser link's
// ignored payments, a goal's cash-out, declined copy offers, the bank rows an entry was taken apart from, the payments
// a receipt is on and those it was turned down for), and hiding a block of Home, of a payment's page or of the plan
// stands apart from its order — a v22 client reads what replaced them as empty and, saving one, writes a whole list
// again that nobody reads. (#883) a v22 client also takes a shared event's payment out while it holds only half of it
// v24 (#888): the copy of a connection's sign-in that a person's devices share is written with the copy it was
// compared with — a v23 client names none, is refused once a copy exists, and leaves its other devices on a sign-in
// the shop has already replaced
export const CLIENT_PROTOCOL = 24;
/** how every request names the build's protocol; the server answers a sync request without a current one 426 */
export const PROTOCOL_HEADER = 'X-Munni-Protocol';
/** the word of that 426 — and of the handshake's own verdict */
export const CLIENT_OUTDATED = 'client-outdated';
/** oldest server protocol this client can safely talk to — its own: this app's rows are in the shape of its one-time
 *  moves (amounts in minor units, a receipt without a total), and a server put back to an older build, or one half-way
 *  a deploy, would hand them to apps that misread them. Raised with every step that changes what is stored */
export const MIN_SERVER_PROTOCOL = 24;

export type ProtocolIssue = typeof CLIENT_OUTDATED | 'server-outdated';

/** both fields are part of the contract: a server that does not advertise them is not supported */
export function protocolIssueFor(server: { protocol: number; minClientProtocol: number }): ProtocolIssue | null {
  if (server.minClientProtocol > CLIENT_PROTOCOL) return 'client-outdated';
  if (server.protocol < MIN_SERVER_PROTOCOL) return 'server-outdated';
  return null;
}
