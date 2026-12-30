import { useQuery } from '@/db/useQuery';
import { useData } from '@/app/data';
import { WHATS_NEW_SEEN_KEY } from '@/application/notifications';
import type { Lang } from '@/i18n';

// every release prepends one entry, all three languages: a curated user-facing changelog, not the git log
export interface WhatsNewEntry {
  version: string;
  date: string; // yyyy-mm-dd
  items: Record<Lang, string>[];
}

export const WHATS_NEW: WhatsNewEntry[] = [
  {
    version: '5.49.0',
    date: '2026-12-30',
    items: [
      {
        en: 'An event that two spaces share keeps its payments whatever order your devices sync in. When a sync was cut short, or two devices added and took out payments at about the same time, munni could take a payment out of the event while it had read only half. It now goes over such an event only once the device has read everything. A payment you took out yourself stays out.',
        nl: 'Een evenement dat twee spaces delen, houdt zijn betalingen, in welke volgorde je apparaten ook synchroniseren. Als een synchronisatie werd afgebroken, of twee apparaten ongeveer tegelijk betalingen toevoegden en eruit haalden, kon munni een betaling uit het evenement halen terwijl het nog maar de helft had gelezen. munni loopt zo’n evenement nu pas na als het apparaat alles heeft gelezen. Een betaling die je er zelf uit haalde, blijft eruit.',
        tr: 'İki alanın paylaştığı bir etkinlik, cihazların hangi sırayla eşitlenirse eşitlensin ödemelerini korur. Bir eşitleme yarıda kesildiğinde ya da iki cihaz aşağı yukarı aynı anda ödeme ekleyip çıkardığında, munni henüz yarısını okumuşken bir ödemeyi etkinlikten çıkarabiliyordu. Artık böyle bir etkinliği ancak cihaz her şeyi okuduktan sonra gözden geçiriyor. Kendi çıkardığın bir ödeme çıkarılmış kalır.',
      },
      {
        en: 'More answers are kept one by one: the amount you set aside for an Unplanned row for this period only, a suggestion you ignore for a Splitser event, the payments you pick when you cash out a goal, categories you decline to copy from another space, an entry you unlink from its bank row, and the payments a receipt is on or was turned down for. What you answer on two devices while one of them is offline is all there after they sync; before, the device that saved last replaced the other’s answers.',
        nl: 'Meer antwoorden worden één voor één bewaard: het bedrag dat je alleen voor deze periode opzijzet voor een rij onder Ongepland, een voorstel dat je negeert bij een Splitser-evenement, de betalingen die je kiest bij het verzilveren van een doel, categorieën die je niet uit een andere space wilt overnemen, een boeking die je loskoppelt van haar bankregel, en de betalingen waar een bonnetje bij hoort of waarvoor het is afgewezen. Wat je op twee apparaten antwoordt terwijl een van de twee offline is, staat er na het synchroniseren allemaal; eerder verving het apparaat dat het laatst opsloeg de antwoorden van het andere.',
        tr: 'Daha fazla yanıt tek tek saklanıyor: Plansız bölümündeki bir satır için yalnızca bu dönem ayırdığın tutar, bir Splitser etkinliğinde yok saydığın öneri, bir hedefi nakde çevirirken seçtiğin ödemeler, başka bir alandan kopyalamak istemediğin kategoriler, banka satırından ayırdığın bir kayıt ve bir fişin bağlı olduğu ya da reddedildiği ödemeler. Biri çevrimdışıyken iki cihazda verdiğin yanıtların hepsi eşitlemeden sonra yerinde durur; önceden son kaydeden cihaz diğerinin yanıtlarının yerini alıyordu.',
      },
      {
        en: 'Hiding and ordering are kept apart for the blocks of Home, the blocks of a payment’s page and the segments of your plan. Hide a block on one device and change the order on another while offline, and both hold.',
        nl: 'Verbergen en volgorde worden apart bewaard voor de blokken van Start, de blokken van de pagina van een betaling en de segmenten van je plan. Verberg op het ene apparaat een blok en verander offline op het andere de volgorde, en beide blijven staan.',
        tr: 'Ana sayfa’nın blokları, bir ödeme sayfasının blokları ve planının bölümleri için gizleme ve sıralama ayrı saklanıyor. Bir cihazda bir bloğu gizle, çevrimdışıyken diğerinde sırayı değiştir: ikisi de kalır.',
      },
      {
        en: 'A payment that counts for a recurring cost stays in it until you take it out yourself. Turning it into money coming in, a balance correction or a payment on a debt now stops with a note that names the cost and the button “Take it out of the recurring cost”; before, the link went without a word. Money coming in does not belong to a recurring cost: a refund is recorded as a reimbursement, and the cost’s schedule stays as it is.',
        nl: 'Een betaling die meetelt voor terugkerende kosten blijft daarin tot je haar er zelf uit haalt. Maak je er binnenkomend geld, een saldocorrectie of een betaling op een schuld van, dan houdt munni dat tegen met een melding die de kosten noemt en de knop “Haal uit de terugkerende kosten”; eerder verdween de koppeling zonder iets te zeggen. Geld dat binnenkomt hoort niet bij terugkerende kosten: geld dat je terugkrijgt leg je vast als terugbetaling, en het schema van de kosten blijft zoals het is.',
        tr: 'Bir düzenli ödemeye sayılan ödeme, sen çıkarana kadar orada kalır. Onu gelen paraya, bakiye düzeltmesine ya da borç ödemesine çevirmek artık düzenli ödemenin adını veren bir notla ve “Düzenli ödemeden çıkar” düğmesiyle durur; önceden bağlantı hiçbir şey söylenmeden kalkıyordu. Gelen para bir düzenli ödemeye ait olmaz: iade, geri ödeme olarak kaydedilir ve düzenli ödemenin takvimi olduğu gibi kalır.',
      },
      {
        en: 'A balance you correct on the day you added a loan, mortgage or credit card now counts: on the account, on Home, in your net worth and in the debt planner. Zero is a balance too. A correction made on such a day before this update stays ignored; correct the balance once more and it is right.',
        nl: 'Een saldo dat je corrigeert op de dag waarop je een lening, hypotheek of creditcard hebt toegevoegd, telt nu mee: op de rekening, op Start, in je nettovermogen en in de aflosplanner. Nul is ook een saldo. Een correctie die je op zo’n dag vóór deze update maakte, blijft genegeerd; corrigeer het saldo nog één keer en het klopt.',
        tr: 'Bir kredi, ipotek ya da kredi kartı eklediğin gün düzelttiğin bakiye artık sayılıyor: hesapta, Ana sayfa’da, net değerinde ve borç ödeme planında. Sıfır da bir bakiyedir. Bu güncellemeden önce böyle bir günde yaptığın düzeltme yok sayılmaya devam eder; bakiyeyi bir kez daha düzelt, doğru olur.',
      },
      {
        en: 'A page you opened by typing or editing its address behaves like any other when a change could not be stored: it stays with what you typed, with “Try again” and “Discard changes”, and back and forward step the right way without extra entries.',
        nl: 'Een pagina die je opende door het adres te typen of aan te passen, gedraagt zich als elke andere wanneer een wijziging niet bewaard kon worden: ze blijft staan met wat je hebt getypt, met “Opnieuw proberen” en “Wijzigingen weggooien”, en terug en vooruit stappen de goede kant op, zonder extra stappen.',
        tr: 'Adresini yazarak ya da düzenleyerek açtığın bir sayfa, bir değişiklik saklanamadığında diğer sayfalar gibi davranır: yazdıklarınla, “Tekrar dene” ve “Değişiklikleri sil” ile açık kalır; geri ve ileri de fazladan adım olmadan doğru yöne gider.',
      },
      {
        en: 'A connection you remove is ended for good, also when the service behind it could not be reached at that moment: munni asks again by itself until it is done, and nothing is fetched from the connection meanwhile. After munni’s server was put back from a backup, a connection can read “On hold after a restore — keep it or remove it”: nothing is fetched from it until its owner picks “Keep this connection” or removes it.',
        nl: 'Een koppeling die je verwijdert, wordt echt beëindigd, ook als de dienst erachter op dat moment niet bereikbaar was: munni vraagt het vanzelf opnieuw tot het gelukt is, en intussen wordt er niets van de koppeling opgehaald. Nadat de server van munni is teruggezet vanuit een back-up, kan bij een koppeling “In de wacht na een herstel — houden of verwijderen” staan: er wordt niets opgehaald tot de eigenaar “Koppeling houden” kiest of de koppeling verwijdert.',
        tr: 'Kaldırdığın bir bağlantı, arkasındaki hizmete o anda ulaşılamasa bile gerçekten sonlandırılır: munni bitene kadar kendiliğinden yeniden sorar ve bu sırada bağlantıdan hiçbir şey getirilmez. munni’nin sunucusu bir yedekten geri yüklendikten sonra bir bağlantıda “Geri yükleme sonrası beklemede — tut ya da kaldır” yazabilir: sahibi “Bu bağlantıyı tut”u seçene ya da bağlantıyı kaldırana kadar buradan hiçbir şey getirilmez.',
      },
      {
        en: 'A receipt line keeps its price per unit with every digit the shop or the ticket states, such as a price per litre with three decimals. An amount munni works out for a line uses that exact price, is rounded once and stays marked as estimated; a printed line amount always wins. Receipts you already have stay as they are.',
        nl: 'Een bonregel houdt zijn prijs per eenheid met elk cijfer dat de winkel of de bon noemt, zoals een literprijs met drie decimalen. Een bedrag dat munni voor een regel uitrekent, gebruikt die exacte prijs, wordt één keer afgerond en blijft als geschat gemarkeerd; een afgedrukt regelbedrag gaat altijd voor. Bonnetjes die je al hebt, blijven zoals ze zijn.',
        tr: 'Bir fiş satırı, birim fiyatını mağazanın ya da fişin belirttiği her basamakla korur; örneğin üç ondalıklı bir litre fiyatı. munni’nin bir satır için hesapladığı tutar bu tam fiyatı kullanır, bir kez yuvarlanır ve tahmini olarak işaretli kalır; basılı satır tutarı her zaman geçerlidir. Elindeki fişler olduğu gibi kalır.',
      },
      {
        en: 'Bringing in a shop’s older receipts goes on where it was after an interruption, such as an answer that got lost or a restart of munni’s server: no days are skipped, no receipt comes in twice, and “All older receipts are in” only shows once every part is stored. You are not asked to sign in again for it while your sign-in at the shop is still good.',
        nl: 'Het binnenhalen van oudere bonnen van een winkel gaat na een onderbreking verder waar het was, bijvoorbeeld na een antwoord dat kwijtraakte of een herstart van de server van munni: er worden geen dagen overgeslagen, geen bon komt twee keer binnen, en “Alle oudere bonnen zijn binnen” staat er pas als elk deel is bewaard. Je hoeft er niet opnieuw voor in te loggen zolang je aanmelding bij de winkel nog geldig is.',
        tr: 'Bir mağazanın eski fişlerinin getirilmesi, kaybolan bir yanıt ya da munni sunucusunun yeniden başlaması gibi bir kesintiden sonra kaldığı yerden sürer: hiçbir gün atlanmaz, hiçbir fiş iki kez gelmez ve “Eski fişlerin hepsi geldi” ancak her parça saklandığında görünür. Mağazadaki oturumun hâlâ geçerliyken bunun için yeniden giriş yapman istenmez.',
      },
    ],
  },
  {
    version: '5.48.1',
    date: '2026-12-30',
    items: [
      {
        en: 'A payment you add to an event that two spaces share stays in the event. In a rare moment, while munni was already going over that event in the background, the payment could drop out of it again right after you added it.',
        nl: 'Een betaling die je toevoegt aan een evenement dat twee spaces delen, blijft in het evenement. Op een zeldzaam moment, terwijl munni dat evenement op de achtergrond al naliep, kon de betaling er meteen na het toevoegen weer uit vallen.',
        tr: 'İki alanın paylaştığı bir etkinliğe eklediğin ödeme etkinlikte kalır. Nadir bir anda, munni o etkinliği arka planda zaten gözden geçirirken, ödeme eklendikten hemen sonra etkinlikten yeniden düşebiliyordu.',
      },
    ],
  },
  {
    version: '5.48.0',
    date: '2026-12-30',
    items: [
      {
        en: 'A photo of a receipt is read once. If the answer gets lost on its way, or you close munni while it reads, munni asks for it again by itself as soon as there is a connection and the lines land on the receipt; the photo is not read or counted a second time.',
        nl: 'Een foto van een bonnetje wordt één keer gelezen. Raakt het antwoord onderweg kwijt, of sluit je munni terwijl er gelezen wordt, dan vraagt munni er vanzelf opnieuw om zodra er verbinding is en komen de regels op het bonnetje; de foto wordt geen tweede keer gelezen of geteld.',
        tr: 'Bir fiş fotoğrafı bir kez okunur. Yanıt yolda kaybolursa ya da okuma sürerken munni’yi kapatırsan, munni bağlantı gelir gelmez yanıtı kendiliğinden yeniden ister ve satırlar fişe yerleşir; fotoğraf ikinci kez okunmaz ve sayılmaz.',
      },
      {
        en: 'When you file a receipt line under another category than the one suggested, the space remembers it: the same product from the same shop is suggested that way from then on, for everybody in the space and on all their devices. Other spaces keep their own, and nothing you already confirmed changes.',
        nl: 'Als je een bonregel onder een andere categorie zet dan werd voorgesteld, onthoudt de space dat: hetzelfde product van dezelfde winkel wordt voortaan zo voorgesteld, voor iedereen in de space en op al hun apparaten. Andere spaces houden hun eigen keuzes, en wat je al bevestigd hebt verandert niet.',
        tr: 'Bir fiş satırını önerilenden başka bir kategoriye koyduğunda alan bunu hatırlar: aynı mağazanın aynı ürünü bundan sonra öyle önerilir; alandaki herkes için ve tüm cihazlarında. Diğer alanlar kendi tercihlerini korur ve önceden onayladığın hiçbir şey değişmez.',
      },
      {
        en: 'More picks are kept one by one: the accounts of Safe to spend and what it keeps aside from your plan, the accounts on Home’s balance card, the accounts behind Goals and Planning, and the main categories you switch off. What you tick or clear on two devices, also offline, all stands afterwards.',
        nl: 'Meer keuzes worden één voor één bewaard: de rekeningen van Vrij te besteden en wat het opzij houdt uit je plan, de rekeningen op de saldokaart van Start, de rekeningen achter Doelen en Plannen, en de hoofdcategorieën die je uitzet. Wat je op twee apparaten aan- of uitvinkt, ook offline, blijft daarna allemaal staan.',
        tr: 'Daha fazla seçim tek tek saklanıyor: Harcanabilir’in hesapları ve planından ayırdıkları, Ana sayfa’daki bakiye kartının hesapları, Hedefler ve Planlama’nın arkasındaki hesaplar ve kapattığın ana kategoriler. İki cihazda, çevrimdışıyken de, işaretlediğin ya da kaldırdığın her şey sonradan yerinde durur.',
      },
      {
        en: 'An amount that can be read two ways says under the field how it was read (“Read as …”). In a currency with three decimals the field asks which of the two you mean before it saves. Zero is taken where it is a value, such as a budget or a balance.',
        nl: 'Een bedrag dat op twee manieren gelezen kan worden, zegt onder het veld hoe het gelezen is (“Gelezen als …”). In een valuta met drie decimalen vraagt het veld welke van de twee je bedoelt voordat het opslaat. Nul wordt aangenomen waar het een waarde is, zoals bij een budget of een saldo.',
        tr: 'İki şekilde okunabilen bir tutar, alanın altında nasıl okunduğunu söyler (“… olarak okundu”). Üç ondalıklı bir para biriminde alan, kaydetmeden önce ikisinden hangisini kastettiğini sorar. Sıfır, bir bütçe ya da bakiye gibi bir değer olduğu yerde kabul edilir.',
      },
      {
        en: 'A field that saves by itself, like a payment’s note, no longer loses its text when you leave the page straight away. If your device could not store it, the page or sheet stays with what you typed and offers “Try again” and “Discard changes”.',
        nl: 'Een veld dat vanzelf opslaat, zoals de notitie van een betaling, raakt zijn tekst niet meer kwijt als je de pagina meteen verlaat. Kon je apparaat het niet bewaren, dan blijft de pagina of het venster staan met wat je hebt getypt, met “Opnieuw proberen” en “Wijzigingen weggooien”.',
        tr: 'Kendiliğinden kaydeden bir alan, örneğin bir ödemenin notu, sayfadan hemen ayrıldığında artık metnini kaybetmez. Cihazın saklayamadıysa sayfa ya da pencere yazdıklarınla açık kalır ve “Tekrar dene” ile “Değişiklikleri sil” seçeneklerini sunar.',
      },
      {
        en: 'munni now tells a change that failed from one whose answer got lost. “Couldn’t confirm the change” means it may have arrived: munni looks as soon as the connection is back and says whether it went through, so nothing is done twice. A change that is kept on your device reads “Saved locally, waiting to sync.”',
        nl: 'munni onderscheidt nu een wijziging die mislukt is van een waarvan het antwoord kwijtraakte. “Kon de wijziging niet bevestigen” betekent dat ze misschien wel is aangekomen: munni kijkt zodra er weer verbinding is en zegt of het gelukt is, zodat niets dubbel gebeurt. Een wijziging die op je apparaat staat, heet “Lokaal opgeslagen, wacht op sync.”',
        tr: 'munni artık başarısız olan bir değişikliği, yanıtı kaybolan bir değişiklikten ayırıyor. “Değişiklik doğrulanamadı”, değişikliğin ulaşmış olabileceği anlamına gelir: munni bağlantı geri gelir gelmez bakar ve gerçekleşip gerçekleşmediğini söyler; böylece hiçbir şey iki kez yapılmaz. Cihazında duran bir değişiklik “Cihaza kaydedildi, eşitlenmeyi bekliyor.” diye görünür.',
      },
      {
        en: 'When it was munni itself that could not reach a bank or shop, the card says so: munni tries again by itself and you are not asked to reconnect. A shop’s older receipts that stopped coming in go on at the next sync, without a new sign-in.',
        nl: 'Als munni zelf een bank of winkel even niet kon bereiken, zegt de kaart dat: munni probeert het vanzelf opnieuw en je hoeft niet opnieuw te koppelen. Oudere bonnen van een winkel die niet meer binnenkwamen, gaan bij de volgende synchronisatie verder, zonder opnieuw in te loggen.',
        tr: 'Bir bankaya ya da mağazaya ulaşamayan munni’nin kendisi olduğunda kart bunu söyler: munni kendiliğinden yeniden dener ve senden yeniden bağlanman istenmez. Bir mağazanın gelmeyi bırakan eski fişleri, yeniden giriş yapmadan bir sonraki senkronizasyonda devam eder.',
      },
      {
        en: 'Which accounts are offered as the other side of a payment now depends on the account, the direction and the category together, the same on every screen. A repayment arriving on a credit card offers your current, savings and cash accounts. An account of another space can be the other side too, recognised by its account number or picked by hand: nothing is written in that space and each space keeps its own category.',
        nl: 'Welke rekeningen als tegenrekening van een betaling worden aangeboden, hangt nu af van de rekening, de richting en de categorie samen, op elk scherm hetzelfde. Een aflossing die op een creditcard binnenkomt, biedt je betaal-, spaar- en contantrekeningen aan. Ook een rekening van een andere space kan de tegenrekening zijn, herkend aan het rekeningnummer of met de hand gekozen: in die space wordt niets geschreven en elke space houdt haar eigen categorie.',
        tr: 'Bir ödemenin karşı tarafı olarak hangi hesapların sunulacağı artık hesaba, yöne ve kategoriye birlikte bağlı; her ekranda aynı. Kredi kartına gelen bir geri ödeme için vadesiz, tasarruf ve nakit hesapların sunulur. Başka bir alanın hesabı da karşı taraf olabilir; hesap numarasından tanınır ya da elle seçilir: o alana hiçbir şey yazılmaz ve her alan kendi kategorisini korur.',
      },
      {
        en: 'The amount of a movement between two of your accounts can be changed from either side: in one currency both sides follow in the same save, in two currencies the other side keeps its amount. Where the bank stated the amount, or the entry is one part of a split, the form says why it cannot change there. A payment with reimbursements linked to it is not turned around until they are removed: the form says so, and “Manage reimbursements” opens them.',
        nl: 'Het bedrag van een verplaatsing tussen twee van je rekeningen kun je vanaf beide kanten wijzigen: in één valuta volgen beide kanten in dezelfde opslag, bij twee valuta’s houdt de andere kant haar bedrag. Waar de bank het bedrag heeft opgegeven, of de boeking één deel van een splitsing is, zegt het formulier waarom het daar niet kan. Een betaling waaraan terugbetalingen hangen, draai je pas om als die eraf zijn: het formulier zegt dat, en “Terugbetalingen beheren” opent ze.',
        tr: 'İki hesabın arasındaki bir hareketin tutarı her iki taraftan da değiştirilebilir: tek para biriminde iki taraf aynı kayıtta birlikte değişir, iki para biriminde diğer taraf kendi tutarını korur. Tutarı bankanın bildirdiği ya da kaydın bölünmüş bir ödemenin tek parçası olduğu yerde form, orada neden değiştirilemediğini söyler. Geri ödemeleri bağlı olan bir ödeme, onlar kaldırılmadan ters çevrilmez: form bunu söyler ve “Geri ödemeleri yönet” onları açar.',
      },
      {
        en: 'Merging a manual account into its bank account takes along every entry the bank does not have, also the ones munni made for your payments. They stay linked and can still be matched with what the bank sends later, and the balance stays the bank’s number.',
        nl: 'Een handmatige rekening samenvoegen met haar bankrekening neemt elke boeking mee die de bank niet heeft, ook de boekingen die munni voor je betalingen maakte. Ze blijven gekoppeld en kunnen nog worden gematcht met wat de bank later stuurt, en het saldo blijft het getal van de bank.',
        tr: 'Manuel bir hesabı banka hesabıyla birleştirmek, bankada olmayan her kaydı, munni’nin ödemelerin için oluşturduklarını da, beraberinde götürür. Bağlantıları korunur ve bankanın sonradan gönderdikleriyle hâlâ eşleştirilebilirler; bakiye de bankanın rakamı olarak kalır.',
      },
      {
        en: 'Archived events and goals, paid-off loans, ended recurring costs and other records of the past are as readable as live ones; a label or their section says they are over. A row you can pick reacts over its whole width and is comfortably high for a finger. A price per piece keeps the decimals it is quoted with.',
        nl: 'Gearchiveerde evenementen en doelen, afgeloste leningen, beëindigde terugkerende kosten en andere gegevens van vroeger zijn net zo leesbaar als lopende; een label of hun sectie zegt dat ze voorbij zijn. Een rij die je kunt kiezen, reageert over de hele breedte en is ruim hoog genoeg voor een vinger. Een prijs per stuk houdt de decimalen waarmee hij wordt genoteerd.',
        tr: 'Arşivlenmiş etkinlikler ve hedefler, kapanmış krediler, sona ermiş düzenli giderler ve geçmişe ait diğer kayıtlar güncel olanlar kadar okunaklı; bittiklerini bir etiket ya da bulundukları bölüm söyler. Seçebildiğin bir satır tüm genişliğiyle tepki verir ve parmak için rahat bir yüksekliktedir. Birim fiyat, kote edildiği ondalıkları korur.',
      },
      {
        en: 'If the server is ever set back to an earlier state on purpose, changes that were still waiting on a device are no longer sent by themselves. Settings → Sync lists them per space, and you choose “Send these changes” or “Discard”. The owner of a shared space may be asked to check who has access.',
        nl: 'Wordt de server ooit met opzet teruggezet naar een eerdere stand, dan worden wijzigingen die nog op een apparaat wachtten niet meer vanzelf verstuurd. Instellingen → Synchronisatie toont ze per space en jij kiest “Deze wijzigingen versturen” of “Weggooien”. De eigenaar van een gedeelde space kan worden gevraagd te controleren wie toegang heeft.',
        tr: 'Sunucu bir gün bilerek önceki bir duruma döndürülürse, bir cihazda bekleyen değişiklikler artık kendiliğinden gönderilmez. Ayarlar → Senkronizasyon bunları alan alan listeler; “Bu değişiklikleri gönder” ya da “Sil” seçeneğini sen seçersin. Paylaşılan bir alanın sahibinden kimlerin erişimi olduğunu kontrol etmesi istenebilir.',
      },
      {
        en: 'This update is needed on every device: an app from before asks you to update once before it syncs again. On a phone, install the new version from the store.',
        nl: 'Deze update is op elk apparaat nodig: een app van daarvoor vraagt je één keer bij te werken voordat hij weer synchroniseert. Installeer op een telefoon de nieuwe versie uit de winkel.',
        tr: 'Bu güncelleme her cihazda gerekli: önceki bir uygulama yeniden senkronize olmadan önce senden bir kez güncelleme ister. Telefonda yeni sürümü mağazadan yükle.',
      },
    ],
  },
  {
    version: '5.47.0',
    date: '2026-12-29',
    items: [
      {
        en: 'Under All your receipts, “Categorise the receipts you have” now takes all of them in one go instead of five a tap. Before anything is read, a sheet says how many receipts that is, how many reads you have left and what it is estimated to cost. After “Go ahead” the reading goes on in the background, on whatever screen you are; a row under the bell says when it is done.',
        nl: 'Onder Al je bonnetjes neemt “De bonnetjes die je hebt categoriseren” ze nu allemaal in één keer, in plaats van vijf per tik. Voordat er iets wordt gelezen, zegt een venster om hoeveel bonnetjes het gaat, hoeveel leesbeurten je nog hebt en wat het naar schatting kost. Na “Doorgaan” gaat het lezen op de achtergrond verder, op welk scherm je ook bent; een regel onder de bel zegt wanneer het klaar is.',
        tr: 'Tüm fişlerin altında “Elindeki fişleri kategorile” artık beşer beşer değil, hepsini tek seferde alıyor. Hiçbir şey okunmadan önce bir pencere kaç fiş olduğunu, kaç okuma hakkın kaldığını ve tahmini maliyeti söyler. “Devam et” dedikten sonra okuma, hangi ekranda olursan ol arka planda sürer; bittiğinde zilin altındaki bir satır bunu bildirir.',
      },
      {
        en: 'Connecting a shop now fetches the last 30 days first, so you can use it at once. The older receipts follow by themselves, newest first, also with munni closed, and the shop’s card says how far back they are in.',
        nl: 'Een winkel koppelen haalt nu eerst de laatste 30 dagen op, zodat je hem meteen kunt gebruiken. De oudere bonnen volgen vanzelf, de nieuwste eerst, ook als munni dicht is, en de kaart van de winkel zegt tot hoe ver terug ze binnen zijn.',
        tr: 'Bir mağazayı bağlamak artık önce son 30 günü getiriyor; böylece onu hemen kullanabilirsin. Eski fişler, en yenisinden başlayarak kendiliğinden gelir, munni kapalıyken de; mağazanın kartı ne kadar geriye gidildiğini söyler.',
      },
      {
        en: 'A save that your device could not store no longer looks as if it went through: the form stays open with what you typed and says so. This holds for every form and switch in munni. A change that is on the device and only waits to be synced is still simply saved.',
        nl: 'Een opslag die je apparaat niet kon bewaren, ziet er niet meer uit alsof hij gelukt is: het formulier blijft open met wat je hebt getypt en zegt het. Dat geldt voor elk formulier en elke schakelaar in munni. Een wijziging die op het apparaat staat en alleen nog moet synchroniseren, is gewoon opgeslagen.',
        tr: 'Cihazının saklayamadığı bir kayıt artık olmuş gibi görünmüyor: form, yazdıklarınla açık kalır ve bunu söyler. Bu, munni’deki her form ve her anahtar için geçerli. Cihazda duran ve yalnızca senkronize edilmeyi bekleyen bir değişiklik ise yine kaydedilmiş sayılır.',
      },
      {
        en: 'An amount is typed as it is written, in every amount field: digits are whole units and the decimal mark starts the cents, so “125” is 125. An empty field no longer fills the cents from the right. A field shows one note for one problem, and asks for an amount only where none is typed.',
        nl: 'Een bedrag typ je zoals je het schrijft, in elk bedragveld: cijfers zijn hele eenheden en het decimaalteken begint de centen, dus “125” is 125. Een leeg veld vult de centen niet meer van rechts. Een veld toont één melding per probleem en vraagt alleen om een bedrag waar er geen is getypt.',
        tr: 'Tutar, her tutar alanında yazıldığı gibi girilir: rakamlar tam birimlerdir ve ondalık işareti kuruşları başlatır; yani “125”, 125’tir. Boş bir alan artık kuruşları sağdan doldurmaz. Bir alan tek bir sorun için tek bir not gösterir ve yalnızca hiçbir tutar yazılmamışsa tutar ister.',
      },
      {
        en: 'A payment you turn around, from money out to money in or back, keeps its category only when that still fits. A category with a clear opposite, such as money set aside and money taken out of savings, becomes that opposite; otherwise the form asks you to pick another one.',
        nl: 'Een betaling die je omdraait, van geld eruit naar geld erin of terug, houdt haar categorie alleen als die nog past. Een categorie met een duidelijke tegenhanger, zoals geld opzijzetten en geld opnemen uit spaargeld, wordt die tegenhanger; anders vraagt het formulier je een andere te kiezen.',
        tr: 'Yönünü çevirdiğin bir ödeme, giden paradan gelen paraya ya da tersine, kategorisini yalnızca hâlâ uyuyorsa korur. Açık bir karşılığı olan kategori, örneğin birikime ayrılan ve birikimden çekilen para, o karşılığa dönüşür; aksi halde form senden başka bir kategori seçmeni ister.',
      },
      {
        en: 'A payment on a savings or brokerage account can name nearly any account as its other side: a bank account, cash, a credit card, another savings account or a brokerage account, also one outside the space. Loans and mortgages are not offered there.',
        nl: 'Een betaling op een spaar- of beleggingsrekening kan bijna elke rekening als tegenrekening noemen: een betaalrekening, contant geld, een creditcard, een andere spaarrekening of een beleggingsrekening, ook een van buiten de space. Leningen en hypotheken worden daar niet aangeboden.',
        tr: 'Tasarruf ya da aracı kurum hesabındaki bir ödeme, karşı taraf olarak neredeyse her hesabı gösterebilir: banka hesabı, nakit, kredi kartı, başka bir tasarruf hesabı ya da aracı kurum hesabı; alanın dışındaki bir hesap da olabilir. Krediler ve ipotekler orada sunulmaz.',
      },
      {
        en: 'The ticks in a graph are kept one by one. Categories and accounts you tick or clear on two devices, also offline, all stand afterwards, and two devices that each add a graph both keep theirs.',
        nl: 'De vinkjes in een grafiek worden één voor één bewaard. Categorieën en rekeningen die je op twee apparaten aan- of uitvinkt, ook offline, blijven daarna allemaal staan, en twee apparaten die elk een grafiek toevoegen, houden allebei de hunne.',
        tr: 'Bir grafikteki işaretler tek tek saklanır. İki cihazda, çevrimdışıyken de, işaretlediğin ya da kaldırdığın kategoriler ve hesaplar sonradan hepsi yerinde durur; ayrı ayrı grafik ekleyen iki cihazın ikisi de kendi grafiğini korur.',
      },
      {
        en: 'A payment you open from another space is saved where it is kept: nothing is copied and it does not change owner. If you may write there, you can edit and delete it from any space; what a space adds of its own, like the category and notes, stays that space’s own.',
        nl: 'Een betaling die je vanuit een andere space opent, wordt opgeslagen waar ze wordt bewaard: er wordt niets gekopieerd en ze wisselt niet van eigenaar. Mag je daar schrijven, dan kun je haar vanuit elke space bewerken en verwijderen; wat een space er zelf aan toevoegt, zoals de categorie en notities, blijft van die space.',
        tr: 'Başka bir alandan açtığın bir ödeme, saklandığı yere kaydedilir: hiçbir şey kopyalanmaz ve sahibi değişmez. Orada yazma hakkın varsa onu her alandan düzenleyebilir ve silebilirsin; bir alanın kendi eklediği şeyler, örneğin kategori ve notlar, o alanın kendisinde kalır.',
      },
      {
        en: 'Where several can be picked the mark is a square, where exactly one can it is round, the same everywhere in munni. The breakdown in Trends lists every category instead of wrapping the smaller ones up as “Other”, and the list in “Link an expense” no longer jumps while you scroll.',
        nl: 'Waar je er meerdere kunt kiezen is het teken een vierkant, waar je er precies één kunt kiezen is het rond, overal in munni hetzelfde. De verdeling in Trends toont elke categorie in plaats van de kleinere samen te nemen als “Overig”, en de lijst in “Uitgave koppelen” verspringt niet meer tijdens het scrollen.',
        tr: 'Birden fazla seçilebilen yerde işaret kare, yalnızca bir tane seçilebilen yerde yuvarlaktır; munni’nin her yerinde aynı. Eğilimler’deki dağılım, küçük kategorileri “Diğer” altında toplamak yerine her kategoriyi listeler ve “Gider bağla” listesi kaydırırken artık zıplamaz.',
      },
      {
        en: 'A request that gets no answer, or a server that is busy for a moment, is no longer an error. Background work tries again by itself and your change stays on the device; what you pressed yourself says, where you pressed it, that it did not go through.',
        nl: 'Een verzoek dat geen antwoord krijgt, of een server die even bezet is, is geen fout meer. Werk op de achtergrond probeert het vanzelf opnieuw en je wijziging blijft op het apparaat; wat je zelf hebt ingedrukt, zegt op die plek dat het niet is gelukt.',
        tr: 'Yanıt alamayan bir istek ya da bir an için meşgul olan bir sunucu artık hata sayılmıyor. Arka plandaki işler kendiliğinden yeniden dener ve değişikliğin cihazda kalır; kendi bastığın bir şey ise bastığın yerde gerçekleşmediğini söyler.',
      },
      {
        en: 'This update is needed on every device: an app from before asks you to update once before it syncs again. On a phone, install the new version from the store.',
        nl: 'Deze update is op elk apparaat nodig: een app van daarvoor vraagt je één keer bij te werken voordat hij weer synchroniseert. Installeer op een telefoon de nieuwe versie uit de winkel.',
        tr: 'Bu güncelleme her cihazda gerekli: önceki bir uygulama yeniden senkronize olmadan önce senden bir kez güncelleme ister. Telefonda yeni sürümü mağazadan yükle.',
      },
    ],
  },
  {
    version: '5.46.0',
    date: '2026-12-27',
    items: [
      {
        en: 'A form now saves only what you changed. If another device changes the same transaction, account, recurring cost, investment or graph while you have it open, the fields you have not touched follow that change, and your save leaves it standing. Amounts that belong together, like a transaction and the categories it is spread over, are still written together.',
        nl: 'Een formulier slaat nu alleen op wat je zelf hebt gewijzigd. Wijzigt een ander apparaat dezelfde transactie, rekening, terugkerende kosten, belegging of grafiek terwijl jij het formulier open hebt, dan volgen de velden die je niet hebt aangeraakt die wijziging, en jouw opslag laat haar staan. Bedragen die bij elkaar horen, zoals een transactie en de categorieën waarover ze is verdeeld, worden nog steeds samen opgeslagen.',
        tr: 'Bir form artık yalnızca senin değiştirdiğini kaydediyor. Sen formu açıkken başka bir cihaz aynı işlemi, hesabı, düzenli ödemeyi, yatırımı ya da grafiği değiştirirse, dokunmadığın alanlar o değişikliği izler ve senin kaydın onu yerinde bırakır. Birbirine ait tutarlar, örneğin bir işlem ve dağıtıldığı kategoriler, yine birlikte yazılır.',
      },
      {
        en: 'A receipt from a shop now says where its order stands: pending, cancelled or refunded. A cancelled order is never suggested for a payment. In the receipts list the marks beside a name are small icons, so the name keeps its room on a phone.',
        nl: 'Een bon van een winkel zegt nu hoe het met de bestelling staat: in behandeling, geannuleerd of terugbetaald. Een geannuleerde bestelling wordt nooit bij een betaling voorgesteld. In de lijst met bonnetjes zijn de markeringen naast een naam kleine pictogrammen, zodat de naam op een telefoon zijn ruimte houdt.',
        tr: 'Bir mağazadan gelen fiş artık siparişinin durumunu söylüyor: beklemede, iptal edildi ya da iade edildi. İptal edilen bir sipariş hiçbir ödeme için önerilmez. Fiş listesinde adın yanındaki işaretler küçük simgeler oldu; böylece ad telefonda yerini korur.',
      },
      {
        en: 'Charts read better at every width. In a wide window the words are a little larger, also in a narrow chart, instead of the whole chart being stretched. On the balance line each payday has a dot with its name right beside it; where the name has no room there the dot is a ring, and a tap or the pointer shows which income it was.',
        nl: 'Grafieken lezen beter op elke breedte. In een breed venster zijn de woorden iets groter, ook in een smalle grafiek, in plaats van dat de hele grafiek wordt uitgerekt. Op de saldolijn heeft elke betaaldag een punt met de naam er vlak naast; waar de naam daar geen plaats heeft is de punt een ring, en een tik of de aanwijzer laat zien welk inkomen het was.',
        tr: 'Grafikler her genişlikte daha iyi okunuyor. Geniş bir pencerede grafiğin tamamı gerilmek yerine yazılar biraz daha büyük, dar bir grafikte de. Bakiye çizgisinde her maaş gününün bir noktası ve hemen yanında adı var; ada orada yer olmayan yerde nokta bir halka olur ve bir dokunuş ya da imleç hangi gelir olduğunu gösterir.',
      },
      {
        en: 'Small text is easier to read, in light and in dark mode: hints, empty lists, placeholders and second lines use a stronger grey, and the ochre and red status words are a little darker. A switch that stands at off is easier to see as well.',
        nl: 'Kleine tekst is beter leesbaar, in de lichte en de donkere weergave: hints, lege lijsten, voorbeeldtekst en tweede regels gebruiken een sterker grijs, en de okergele en rode statuswoorden zijn iets donkerder. Een schakelaar die uit staat is ook beter te zien.',
        tr: 'Küçük yazılar açık ve koyu modda daha kolay okunuyor: ipuçları, boş listeler, yer tutucular ve ikinci satırlar daha güçlü bir gri kullanır; hardal sarısı ve kırmızı durum sözcükleri biraz daha koyudur. Kapalı duran bir anahtar da daha kolay görülür.',
      },
      {
        en: 'An amount you type is read the way your language writes it: a thousands mark stays a thousands mark, and a field says so when its digits make no number. Prefilled amounts, percentages and rates follow the language as well.',
        nl: 'Een bedrag dat je typt, wordt gelezen zoals jouw taal het schrijft: een duizendtalteken blijft een duizendtalteken, en een veld zegt het wanneer de cijfers geen getal vormen. Vooraf ingevulde bedragen, percentages en rentes volgen de taal ook.',
        tr: 'Yazdığın tutar, dilinin yazdığı biçimde okunur: binlik ayırıcı binlik ayırıcı olarak kalır ve rakamlar bir sayı oluşturmuyorsa alan bunu söyler. Önceden doldurulan tutarlar, yüzdeler ve oranlar da dili izler.',
      },
      {
        en: 'Sheets behave better. A sheet under another one stays solid and dims; the back button also closes a running tour, an enlarged picture and the language picker; with a keyboard, Tab stays inside the open sheet.',
        nl: 'Vensters gedragen zich beter. Een venster onder een ander blijft dekkend en wordt gedimd; de terugknop sluit ook een lopende rondleiding, een vergrote foto en de taalkeuze; met een toetsenbord blijft Tab binnen het open venster.',
        tr: 'Pencereler daha iyi davranıyor. Başka bir pencerenin altındaki pencere opak kalır ve kararır; geri düğmesi süren bir turu, büyütülmüş bir resmi ve dil seçiciyi de kapatır; klavyede Tab açık pencerenin içinde kalır.',
      },
      {
        en: 'While you sign in to a shop on a streamed page, a tap shows where it landed, and a line says that your input was sent and the page has not answered yet.',
        nl: 'Terwijl je op een gestreamde pagina bij een winkel inlogt, laat een tik zien waar hij terechtkwam, en een regel zegt dat je invoer is verstuurd en de pagina nog niet heeft gereageerd.',
        tr: 'Bir mağazaya canlı aktarılan sayfada giriş yaparken, bir dokunuş nereye geldiğini gösterir ve bir satır girdinin gönderildiğini, sayfanın henüz yanıt vermediğini söyler.',
      },
      {
        en: 'The server’s data is now backed up every night, encrypted. If a backup ever has to be put back, the app says so once and brings this device in line with it; Sync under Settings lists what the device keeps.',
        nl: 'De gegevens op de server worden nu elke nacht versleuteld geback-upt. Moet er ooit een back-up worden teruggezet, dan zegt de app dat één keer en brengt dit apparaat ermee in lijn; Synchronisatie onder Instellingen toont wat het apparaat bewaart.',
        tr: 'Sunucudaki veriler artık her gece şifreli olarak yedekleniyor. Bir yedeğin geri yüklenmesi gerekirse uygulama bunu bir kez söyler ve bu cihazı onunla uyumlu hale getirir; Ayarlar altındaki Senkronizasyon cihazın neyi sakladığını listeler.',
      },
      {
        en: 'In Dutch the first screen is called “Start” and a space is called “space” everywhere.',
        nl: 'In het Nederlands heet het eerste scherm overal “Start” en een space overal “space”.',
        tr: 'Felemenkçede ilk ekran her yerde “Start”, bir alan her yerde “space” olarak geçiyor.',
      },
      {
        en: 'This update is needed on every device: an app from before asks you to update once before it syncs again. On a phone, install the new version from the store.',
        nl: 'Deze update is op elk apparaat nodig: een app van daarvoor vraagt je één keer bij te werken voordat hij weer synchroniseert. Installeer op een telefoon de nieuwe versie uit de winkel.',
        tr: 'Bu güncelleme her cihazda gerekli: önceki bir uygulama yeniden senkronize olmadan önce senden bir kez güncelleme ister. Telefonda yeni sürümü mağazadan yükle.',
      },
    ],
  },
  {
    version: '5.45.0',
    date: '2026-12-25',
    items: [
      {
        en: 'Every amount now keeps its own currency. Home, Trends, budgets, goals, events and Safe to spend convert an amount in another currency at the rate of its own day before they add it. A figure that holds a converted amount shows “≈”; an amount without an exchange rate is left out, and a line under the figure says so.',
        nl: 'Elk bedrag houdt nu zijn eigen valuta. Start, Trends, budgetten, doelen, evenementen en Vrij te besteden rekenen een bedrag in een andere valuta eerst om tegen de koers van zijn eigen dag en tellen het dan pas mee. Een cijfer waarin een omgerekend bedrag zit, toont “≈”; een bedrag zonder wisselkoers telt niet mee, en een regel onder het cijfer zegt dat.',
        tr: 'Her tutar artık kendi para birimini koruyor. Ana sayfa, Eğilimler, bütçeler, hedefler, etkinlikler ve Harcanabilir, başka para birimindeki bir tutarı toplamadan önce kendi gününün kuruyla çevirir. İçinde çevrilmiş tutar olan bir rakam “≈” gösterir; döviz kuru olmayan bir tutar hesaba katılmaz ve rakamın altındaki bir satır bunu söyler.',
      },
      {
        en: 'An account has one currency of its own, the same in every space that shows it. An account that came without one says “Currency not chosen yet”: choose it once under Edit account. After that it stays.',
        nl: 'Een rekening heeft één eigen valuta, dezelfde in elke space die haar toont. Bij een rekening die zonder valuta binnenkwam staat “Valuta nog niet gekozen”: kies haar één keer onder Rekening bewerken. Daarna ligt ze vast.',
        tr: 'Bir hesabın tek bir kendi para birimi var; hesabı gösteren her alanda aynıdır. Para birimi olmadan gelen bir hesapta “Para birimi henüz seçilmedi” yazar: Hesabı düzenle altında bir kez seç. Sonra değişmez.',
      },
      {
        en: 'A payment can hold several receipts. Mark them together when you attach a receipt, also in the review. The payment’s page shows a card for each, and “Categorise by receipt” reads all their lines in one list. Receipts of one shop that only together make up a payment are suggested together.',
        nl: 'Een betaling kan meerdere bonnen hebben. Vink ze samen aan wanneer je een bon koppelt, ook in de beoordeling. De pagina van de betaling toont voor elke bon een kaart, en “Categoriseer per bonregel” leest al hun regels in één lijst. Bonnen van één winkel die pas samen een betaling vormen, worden samen voorgesteld.',
        tr: 'Bir ödemenin birden çok fişi olabilir. Fiş eklerken, incelemede de, hepsini birlikte işaretle. Ödemenin sayfası her fiş için bir kart gösterir ve “Fişe göre kategorile” hepsinin satırlarını tek listede okur. Aynı mağazanın ancak birlikte bir ödemeyi oluşturan fişleri birlikte önerilir.',
      },
      {
        en: 'A receipt now tells which of its figures were stated, which were worked out (“≈”) and which are missing (a dash). A receipt whose total or a price cannot be read is kept instead of left out.',
        nl: 'Een bon zegt nu welke cijfers erop stonden, welke zijn uitgerekend (“≈”) en welke ontbreken (een streepje). Een bon waarvan het totaal of een prijs niet te lezen is, blijft bewaard in plaats van weg te vallen.',
        tr: 'Bir fiş artık hangi rakamlarının üzerinde yazdığını, hangilerinin hesaplandığını (“≈”) ve hangilerinin eksik olduğunu (bir çizgi) söylüyor. Toplamı ya da bir fiyatı okunamayan fiş atılmak yerine saklanır.',
      },
      {
        en: 'A reimbursement in another currency can now be linked to its payment, with an amount of its own on each side. In the review, reimbursements that match are filed together and linked one by one.',
        nl: 'Een terugbetaling in een andere valuta kun je nu aan haar betaling koppelen, met aan elke kant een eigen bedrag. In de beoordeling worden terugbetalingen die bij elkaar passen samen verwerkt en één voor één gekoppeld.',
        tr: 'Başka para birimindeki bir geri ödeme artık ödemesine bağlanabiliyor; her iki tarafta kendi tutarıyla. İncelemede birbirine uyan geri ödemeler birlikte işlenir ve tek tek bağlanır.',
      },
      {
        en: 'A manual account shows its opening balance plus its own transactions, so its balance always adds up. When two spaces each link the same bank payment to a manual account of their own, each account now gets its transaction. A transfer can also name an account outside its space.',
        nl: 'Een handmatige rekening toont haar beginsaldo plus haar eigen transacties, zodat het saldo altijd klopt. Koppelen twee spaces dezelfde bankbetaling elk aan een eigen handmatige rekening, dan krijgt elke rekening nu haar transactie. Een overboeking kan ook een rekening buiten de space noemen.',
        tr: 'Manuel bir hesap başlangıç bakiyesini ve kendi işlemlerini gösterir; böylece bakiyesi her zaman tutar. İki alan aynı banka ödemesini kendi manuel hesabına bağladığında, artık her hesap kendi işlemini alır. Bir transfer, alanın dışındaki bir hesabı da gösterebilir.',
      },
      {
        en: 'With notifications on, new payments that arrive while the app is closed are already filled in when you open the review. The back button closes an open sheet first. Under Settings, Sync shows how this device stands with the server, and a change that could not be saved says so where you made it.',
        nl: 'Met meldingen aan zijn nieuwe betalingen die binnenkomen terwijl de app dicht is, al ingevuld als je de beoordeling opent. De terugknop sluit eerst een open venster. Onder Instellingen laat Synchronisatie zien hoe dit apparaat ervoor staat bij de server, en een wijziging die niet kon worden opgeslagen, zegt dat op de plek waar je haar deed.',
        tr: 'Bildirimler açıkken, uygulama kapalıyken gelen yeni ödemeler incelemeyi açtığında doldurulmuş olur. Geri düğmesi önce açık pencereyi kapatır. Ayarlar altında Senkronizasyon bu cihazın sunucuyla durumunu gösterir; kaydedilemeyen bir değişiklik bunu yaptığın yerde söyler.',
      },
      {
        en: 'A few figures read differently after this update. In Trends, a part of a payment that is a transfer, a loan or saving no longer counts as spending. A yearly figure on Recurring counts each cost by its own rhythm. A loan read from a registry shows as a debt, with a minus.',
        nl: 'Een paar cijfers lezen anders na deze update. In Trends telt een deel van een betaling dat een overboeking, een lening of sparen is niet meer als uitgave. Een jaarcijfer bij Terugkerend telt elke last in zijn eigen ritme. Een lening die uit een register komt, staat er als schuld, met een min.',
        tr: 'Bu güncellemeden sonra birkaç rakam farklı okunur. Eğilimler’de bir ödemenin transfer, kredi ya da birikim olan parçası artık harcama sayılmaz. Düzenli ödemeler’deki bir yıllık rakam her gideri kendi sıklığıyla sayar. Bir kayıt kurumundan okunan kredi, eksi işaretiyle borç olarak görünür.',
      },
      {
        en: 'This update is needed on every device: an app from before asks you to update once before it syncs again. On a phone, install the new version from the store.',
        nl: 'Deze update is op elk apparaat nodig: een app van daarvoor vraagt je één keer bij te werken voordat hij weer synchroniseert. Installeer op een telefoon de nieuwe versie uit de winkel.',
        tr: 'Bu güncelleme her cihazda gerekli: önceki bir uygulama yeniden senkronize olmadan önce senden bir kez güncelleme ister. Telefonda yeni sürümü mağazadan yükle.',
      },
    ],
  },
  {
    version: '5.44.0',
    date: '2026-12-21',
    items: [
      {
        en: 'Attaching a receipt to a payment has a new sheet. The search stays at the top and “Attach receipt” at the bottom while the list scrolls. Suggested matches stand together, “Jump to” brings you to the receipts around the payment’s day, and “New receipt” is beside the title. Tap a receipt to choose it; “View the receipt” shows it first.',
        nl: 'Een bon aan een betaling koppelen heeft een nieuw venster. Zoeken blijft bovenaan staan en “Bon koppelen” onderaan, terwijl de lijst schuift. Voorgestelde bonnen staan bij elkaar, “Ga naar” brengt je naar de bonnen rond de dag van de betaling, en “Nieuwe bon” staat naast de titel. Tik op een bon om hem te kiezen; “Bon bekijken” laat hem eerst zien.',
        tr: 'Bir ödemeye fiş eklemenin yeni bir penceresi var. Liste kayarken arama üstte, “Fişi ekle” altta kalır. Önerilen eşleşmeler bir arada durur, “tarihine git” seni ödemenin gününe yakın fişlere götürür ve “Yeni fiş” başlığın yanındadır. Seçmek için bir fişe dokun; “Fişi görüntüle” önce onu gösterir.',
      },
      {
        en: 'In the review, the Receipt row is now one thing to tap: it shows the receipt, and “Change receipt” there lets you pick another. The separate eye is gone.',
        nl: 'In de beoordeling is de rij Bon nu één ding om op te tikken: je ziet de bon, en met “Bon wijzigen” kies je daar een andere. Het losse oogje is weg.',
        tr: 'İncelemede Fiş satırı artık tek bir dokunuş: fişi gösterir, oradaki “Fişi değiştir” ile başkasını seçersin. Ayrı göz simgesi kalktı.',
      },
      {
        en: 'The steps of a sync now stay in a box of their own that scrolls, with the newest step in view; scroll up and it waits for you. The lines say what was found (“2 transactions found”), an account without a number is named by its kind, and the result counts only the transactions that are new to you.',
        nl: 'De stappen van een synchronisatie staan nu in een eigen vak dat schuift, met de nieuwste stap in beeld; schuif je omhoog, dan wacht het op je. De regels zeggen wat er gevonden is (“2 transacties gevonden”), een rekening zonder nummer wordt bij haar soort genoemd, en het resultaat telt alleen de transacties die nieuw voor je zijn.',
        tr: 'Bir senkronizasyonun adımları artık kendi kayan kutusunda duruyor; en yeni adım hep görünür, yukarı kaydırırsan seni bekler. Satırlar neyin bulunduğunu söyler (“2 işlem bulundu”), numarası olmayan bir hesap türüyle anılır ve sonuç yalnızca senin için yeni olan işlemleri sayar.',
      },
      {
        en: 'A loan’s details — the original amount, the interest, the payment and its day — now also stand on the account’s own sheet, under All accounts and under This space’s accounts.',
        nl: 'De gegevens van een lening — het oorspronkelijke bedrag, de rente, de aflossing en de dag ervan — staan nu ook in het venster van de rekening zelf, onder Alle rekeningen en onder Rekeningen van deze space.',
        tr: 'Bir kredinin ayrıntıları — başlangıç tutarı, faiz, ödeme ve günü — artık hesabın kendi penceresinde de yer alıyor: Tüm hesaplar altında ve Bu alanın hesapları altında.',
      },
      {
        en: 'A payment you put under a recurring cost yourself no longer waits in the review.',
        nl: 'Een betaling die je zelf onder een vaste last zet, wacht niet meer op je beoordeling.',
        tr: 'Kendin bir düzenli gidere bağladığın ödeme artık incelemede beklemiyor.',
      },
      {
        en: 'Trends with nothing spent yet: Home says so in one line, and the page no longer shows an empty ring.',
        nl: 'Trends zonder uitgaven: Start zegt dat in één regel, en de pagina toont geen lege ring meer.',
        tr: 'Henüz harcama olmayan Eğilimler: Ana sayfa bunu tek satırda söyler, sayfa da artık boş bir halka göstermez.',
      },
      {
        en: 'An event that had gone missing on one of your devices comes back by itself: after this update each device reads its events once more.',
        nl: 'Een evenement dat op een van je apparaten was verdwenen, komt vanzelf terug: na deze update leest elk apparaat zijn evenementen nog één keer in.',
        tr: 'Cihazlarından birinde kaybolan bir etkinlik kendiliğinden geri gelir: bu güncellemeden sonra her cihaz etkinliklerini bir kez daha okur.',
      },
    ],
  },
  {
    version: '5.43.0',
    date: '2026-12-17',
    items: [
      {
        en: 'A loan you fetch from ING now comes with its terms: the interest, the amount you borrowed, the payment per month and its day, as far as ING states them. They are filled in at your next sync. What you change yourself on the loan stays.',
        nl: 'Een lening die je bij ING ophaalt, komt nu met de gegevens ervan: de rente, het bedrag dat je leende, het maandbedrag en de betaaldag, voor zover ING ze noemt. Ze worden ingevuld bij je volgende synchronisatie. Wat je zelf aan de lening wijzigt, blijft staan.',
        tr: 'ING’den aldığın bir kredi artık koşullarıyla geliyor: faiz, borç aldığın tutar, aylık ödeme ve ödeme günü, ING bunları belirttiği kadarıyla. Bir sonraki senkronizasyonda doldurulurlar. Kredide kendi değiştirdiklerin olduğu gibi kalır.',
      },
      {
        en: 'While your bank or shop syncs, you can see what happens: tap the row and the steps appear one by one, up to the number of payments each account brought. The count no longer falls halfway, and the time of the last sync changes only when everything is done.',
        nl: 'Terwijl je bank of winkel synchroniseert, zie je wat er gebeurt: tik op de rij en de stappen verschijnen één voor één, tot en met het aantal betalingen dat elke rekening opleverde. De teller zakt niet meer halverwege, en het tijdstip van de laatste synchronisatie verandert pas als alles klaar is.',
        tr: 'Bankan ya da mağazan senkronize edilirken neler olduğunu görebilirsin: satıra dokun, adımlar birer birer görünür; her hesabın kaç ödeme getirdiği de. Sayı artık yarı yolda düşmüyor ve son senkronizasyonun saati ancak her şey bitince değişiyor.',
      },
      {
        en: 'Amazon: an invoice that the shop made days after your order is now added to the receipt you already have. Invoices that were fetched before but did not show are added too.',
        nl: 'Amazon: een factuur die de winkel pas dagen na je bestelling maakte, komt nu bij het bonnetje dat je al hebt. Facturen die al waren opgehaald maar niet te zien waren, komen er ook bij.',
        tr: 'Amazon: mağazanın siparişinden günler sonra hazırladığı fatura artık sende zaten olan fişe ekleniyor. Daha önce alınmış ama görünmeyen faturalar da ekleniyor.',
      },
      {
        en: 'Did a payment on a loan come back to you in full? Link the money that came back, and the loan no longer counts that payment. For a payment you linked earlier, open it and tap “Take it off”.',
        nl: 'Kreeg je een betaling op een lening helemaal terug? Koppel het geld dat terugkwam, en de lening telt die betaling niet meer mee. Een betaling die je eerder koppelde, open je en dan tik je op “Haal die eraf”.',
        tr: 'Bir krediye yaptığın ödeme sana tamamen geri mi geldi? Geri gelen parayı bağla; kredi o ödemeyi artık saymaz. Daha önce bağladığın bir ödeme için onu aç ve “Oradan kaldır” yazısına dokun.',
      },
      {
        en: 'Invited to munni? You now choose how to sign in right away: with Google or Apple, or with a username and password. Before, you had to make a password first.',
        nl: 'Uitgenodigd voor munni? Je kiest nu meteen hoe je inlogt: met Google of Apple, of met een gebruikersnaam en wachtwoord. Eerst moest je altijd een wachtwoord maken.',
        tr: 'munni’ye davet mi edildin? Artık nasıl giriş yapacağını hemen seçiyorsun: Google veya Apple ile ya da kullanıcı adı ve şifreyle. Önceden ilk olarak bir şifre oluşturman gerekiyordu.',
      },
      {
        en: 'On an iPhone with an almost square screen, the clock and the battery stand in the top right corner. munni now keeps that side free, so nothing hides behind them and every button can be tapped.',
        nl: 'Op een iPhone met een bijna vierkant scherm staan de klok en de batterij rechtsboven in de hoek. munni houdt die kant nu vrij, zodat er niets achter verdwijnt en je op elke knop kunt tikken.',
        tr: 'Ekranı neredeyse kare olan bir iPhone’da saat ve pil sağ üst köşede duruyor. munni artık o tarafı boş bırakıyor; arkalarında hiçbir şey kalmıyor ve her düğmeye dokunabiliyorsun.',
      },
      {
        en: 'Opening munni on a new device now says in one plain line what it does: “Downloading your data”, with how far it is. And a sign-in that cannot start says so, instead of a button that does nothing.',
        nl: 'munni openen op een nieuw apparaat zegt nu in één gewone regel wat er gebeurt: “Je gegevens downloaden”, met hoe ver het is. En een aanmelding die niet kan starten, zegt dat, in plaats van een knop die niets doet.',
        tr: 'munni’yi yeni bir cihazda açtığında ne yaptığını artık tek bir sade satırda söylüyor: “Verilerin indiriliyor”, ne kadar ilerlediğiyle birlikte. Başlatılamayan bir giriş de artık bunu söylüyor; hiçbir şey yapmayan bir düğme kalmıyor.',
      },
      {
        en: 'Offline profile: you can now save everything in one file, locked with a password you choose, and open it on another phone or in a browser. You find it under Global settings → Backup file. munni sends that file nowhere: you decide where it goes.',
        nl: 'Offlineprofiel: je kunt nu alles in één bestand bewaren, op slot met een wachtwoord dat je zelf kiest, en het openen op een andere telefoon of in een browser. Je vindt het bij Algemene instellingen → Back-upbestand. munni stuurt dat bestand nergens heen: jij bepaalt waar het komt.',
        tr: 'Çevrimdışı profil: artık her şeyi kendi seçtiğin bir şifreyle kilitlenmiş tek bir dosyada saklayabilir, başka bir telefonda veya tarayıcıda açabilirsin. Genel ayarlar → Yedek dosyası bölümünde bulursun. munni bu dosyayı hiçbir yere göndermez: nereye gideceğine sen karar verirsin.',
      },
      {
        en: 'In the phone app your data now always stands in its encrypted database. Should that database get damaged, munni puts it right by itself: from the server, or for an offline profile from the copy it keeps on your phone. If that is not possible, a screen says why and what you can do. You don’t have to install the app again.',
        nl: 'In de telefoon-app staan je gegevens nu altijd in de versleutelde database. Raakt die database beschadigd, dan herstelt munni hem zelf: vanaf de server, of voor een offlineprofiel uit de kopie die munni op je telefoon bijhoudt. Lukt dat niet, dan zegt een scherm waarom en wat je kunt doen. Je hoeft de app niet opnieuw te installeren.',
        tr: 'Telefon uygulamasında verilerin artık her zaman şifreli veritabanında duruyor. Bu veritabanı bozulursa munni onu kendisi düzeltir: sunucudan ya da çevrimdışı bir profilde telefonunda tuttuğu kopyadan. Bu mümkün değilse, bir ekran nedenini ve ne yapabileceğini söyler. Uygulamayı yeniden kurman gerekmez.',
      },
    ],
  },
  {
    version: '5.42.0',
    date: '2026-12-16',
    items: [
      {
        en: 'On an iPhone with iOS 27 the munni app closed at once, every time you opened it. This version opens again: update the app to get it.',
        nl: 'Op een iPhone met iOS 27 sloot de munni-app meteen af, elke keer dat je hem opende. Deze versie opent weer: werk de app bij om die te krijgen.',
        tr: 'iOS 27 yüklü bir iPhone’da munni uygulaması her açılışta hemen kapanıyordu. Bu sürüm yeniden açılıyor: almak için uygulamayı güncelle.',
      },
      {
        en: 'The categories munni takes from a receipt now really stand on a new transaction, with the receipt attached. Before, only the review card showed them and the transaction itself still said “Uncategorized”. It still waits in the review for you to confirm or correct.',
        nl: 'De categorieën die munni uit een bonnetje haalt, staan nu echt op een nieuwe transactie, met het bonnetje eraan. Eerst liet alleen de beoordelingskaart ze zien en stond de transactie zelf nog op “Niet gecategoriseerd”. Ze wacht nog steeds bij het beoordelen tot jij bevestigt of verbetert.',
        tr: 'munni’nin bir fişten çıkardığı kategoriler artık yeni bir işlemin üzerinde gerçekten duruyor, fişi de bağlı olarak. Önceden bunları yalnızca inceleme kartı gösteriyordu, işlemin kendisi hâlâ “Kategorisiz” diyordu. İşlem, onaylaman ya da düzeltmen için incelemede beklemeye devam ediyor.',
      },
      {
        en: 'Everything that was still waiting in your review is now filled in as well, however old: category, recurring cost, event, the account on the other side, the receipt that fits — and the title you gave that shop before. Your budgets and balances can shift because of it. You still confirm or correct each one, and what you changed yourself stays as it is.',
        nl: 'Alles wat nog op je beoordeling stond te wachten is nu ook ingevuld, hoe oud ook: categorie, vaste last, evenement, de rekening aan de andere kant, het bonnetje dat past — en de titel die je die winkel eerder gaf. Je budgetten en saldi kunnen daardoor verschuiven. Je bevestigt of verbetert ze nog steeds één voor één, en wat je zelf hebt gewijzigd blijft zoals het is.',
        tr: 'İncelemende hâlâ bekleyen her şey, ne kadar eski olursa olsun, artık dolduruluyor: kategori, düzenli gider, etkinlik, karşı hesap, uyan fiş — ve o mağazaya daha önce verdiğin başlık. Bu yüzden bütçelerin ve bakiyelerin değişebilir. Her birini yine sen onaylıyor ya da düzeltiyorsun; kendi değiştirdiklerin olduğu gibi kalıyor.',
      },
      {
        en: '“Categorise by receipt” opens with munni’s suggestions already on the lines, so “Apply to transaction” works right away. Correct a line first if you want to.',
        nl: '“Categoriseer per bonregel” opent met de suggesties van munni al op de regels, dus “Toepassen op transactie” werkt meteen. Verbeter eerst een regel als je dat wilt.',
        tr: '“Fişe göre kategorile” artık munni’nin önerileri satırların üzerinde hazır açılıyor; “İşleme uygula” hemen çalışıyor. İstersen önce bir satırı düzelt.',
      },
      {
        en: 'On a phone, the picture of a receipt now also enlarges when you open the receipt from the review. It opened behind the receipt before, so the screen seemed stuck.',
        nl: 'Op een telefoon kun je de foto van een bonnetje nu ook vergroten als je het bonnetje vanuit de beoordeling opent. Eerst ging de vergroting achter het bonnetje open, waardoor het scherm leek vast te zitten.',
        tr: 'Telefonda bir fişin fotoğrafı artık fişi incelemeden açtığında da büyütülebiliyor. Önceden büyütülmüş hâli fişin arkasında açılıyordu ve ekran takılmış gibi görünüyordu.',
      },
      {
        en: 'The review card is calmer: it now stands in groups. On top what the payment is, then its categories — with “Categorise by receipt” right under them — then everything you can do with it, from splitting to the reimbursements, and your note at the end. The parts of a split payment stand in the same order.',
        nl: 'De beoordelingskaart is rustiger: hij staat nu in groepen. Bovenaan wat de betaling is, dan de categorieën — met “Categoriseer per bonregel” er direct onder — dan alles wat je ermee kunt doen, van splitsen tot de vergoedingen, en je notitie onderaan. De delen van een gesplitste betaling staan in dezelfde volgorde.',
        tr: 'İnceleme kartı artık daha sakin: gruplar hâlinde duruyor. Üstte ödemenin ne olduğu, sonra kategorileri — hemen altında “Fişe göre kategorile” —, sonra bölmekten geri ödemelere kadar onunla yapabileceğin her şey, en altta da notun. Bölünmüş bir ödemenin parçaları da aynı sırada.',
      },
      {
        en: 'Amazon: if your account has a passkey, Amazon first asks how you want to sign in. munni cannot use a passkey and now picks your password there. If Amazon asks something munni does not know, you see that page and can finish it yourself. Whether Amazon lets the sign-in through shows at your next try.',
        nl: 'Amazon: heeft je account een passkey, dan vraagt Amazon eerst hoe je je wilt aanmelden. munni kan geen passkey gebruiken en kiest daar nu je wachtwoord. Vraagt Amazon iets wat munni niet kent, dan zie je die pagina en kun je het zelf afmaken. Of Amazon de aanmelding doorlaat, blijkt bij je volgende poging.',
        tr: 'Amazon: hesabında geçiş anahtarı varsa Amazon önce nasıl giriş yapmak istediğini soruyor. munni geçiş anahtarı kullanamaz ve orada artık şifreni seçiyor. Amazon munni’nin tanımadığı bir şey sorarsa o sayfayı görür ve kendin tamamlayabilirsin. Amazon’un girişi geçirip geçirmediği bir sonraki denemende belli olur.',
      },
    ],
  },
  {
    version: '5.41.0',
    date: '2026-12-15',
    items: [
      {
        en: 'Amazon: a sign-in that does not get through in the streamed page now leaves a precise record of what the page did with your clicks and typing, so the cause can be found. Nothing else changes: the Amazon connection itself is not repaired yet.',
        nl: 'Amazon: een aanmelding die in de gestreamde pagina niet doorkomt, legt nu precies vast wat de pagina met je klikken en typen deed, zodat de oorzaak te vinden is. Verder verandert er niets: de Amazon-koppeling zelf is nog niet hersteld.',
        tr: 'Amazon: aktarılan sayfada tamamlanamayan bir giriş artık sayfanın tıklamalarınla ve yazdıklarınla ne yaptığını ayrıntılı olarak kaydediyor; böylece neden bulunabilir. Başka bir şey değişmiyor: Amazon bağlantısının kendisi henüz onarılmadı.',
      },
    ],
  },
  {
    version: '5.40.0',
    date: '2026-12-14',
    items: [
      {
        en: 'Every device now shows that it is up to date before it syncs. An app that was not updated stops syncing and shows “Update munni to continue” — everything on the device stays readable. In a browser, reloading is enough; on an iPhone or Android phone, install the new version of the app.',
        nl: 'Elk apparaat laat nu eerst zien dat het bij is voordat het synchroniseert. Een app die niet is bijgewerkt, stopt met synchroniseren en toont “Werk munni bij om verder te gaan” — alles op het apparaat blijft leesbaar. In een browser is herladen genoeg; installeer op een iPhone of Android-telefoon de nieuwe versie van de app.',
        tr: 'Artık her cihaz eşitlemeden önce güncel olduğunu gösteriyor. Güncellenmemiş bir uygulama eşitlemeyi bırakır ve “Devam etmek için munni’yi güncelle” ekranını gösterir — cihazdaki her şey okunabilir kalır. Tarayıcıda yeniden yüklemek yeter; iPhone ya da Android telefonda uygulamanın yeni sürümünü yükle.',
      },
      {
        en: 'Categorise receipt: a line now always stands for its own amount. Amounts can no longer be typed and the cross on a line is gone — tick lines and use “Change category” for everything. When the receipt and the transaction differ, munni settles it by itself: if you paid more than the receipt says, the rest goes to “Other” of the main category your lines share, or stays uncategorized when they come from several; if the receipt says more, the cheapest lines are lowered — and struck through once they are used up — until it fits.',
        nl: 'Bonnetje categoriseren: een regel staat nu altijd voor zijn eigen bedrag. Bedragen typen kan niet meer en het kruisje bij een regel is weg — vink regels aan en gebruik “Categorie wijzigen” voor alles. Verschillen het bonnetje en de transactie, dan lost munni dat zelf op: betaalde je meer dan het bonnetje zegt, dan gaat de rest naar “Overig” van de hoofdcategorie die je regels delen, of blijft hij niet gecategoriseerd als ze uit meerdere komen; zegt het bonnetje meer, dan worden de goedkoopste regels verlaagd — en doorgestreept zodra ze op zijn — tot het klopt.',
        tr: 'Fişi kategorile: bir satır artık her zaman kendi tutarını temsil eder. Tutar yazılamıyor ve satırdaki çarpı kalktı — satırları işaretle ve her şey için “Kategoriyi değiştir”i kullan. Fiş ile işlem farklıysa munni bunu kendisi çözer: fişte yazandan fazla ödediysen kalan, satırlarının ortak ana kategorisinin “Diğer” alt kategorisine gider, satırlar birkaç ana kategoridense kategorisiz kalır; fiş daha fazla tutuyorsa en ucuz satırlar tutar denk gelene kadar düşürülür — tükenen satırın üstü çizilir.',
      },
      {
        en: 'A sign-in page that is streamed to you now works with a mouse and keyboard on a computer: click in the page and type — pasting works too — and scroll with the wheel. A click no longer waits behind the mouse’s own trail. The window for it is also much bigger on a computer: it takes as much of your screen as the page needs.',
        nl: 'Een aanmeldpagina die naar je wordt gestreamd werkt nu op een computer met muis en toetsenbord: klik in de pagina en typ — plakken werkt ook — en scrol met het wieltje. Een klik wacht niet meer achter het spoor van de muis zelf. Het venster ervoor is op een computer ook veel groter: het neemt zoveel van je scherm als de pagina nodig heeft.',
        tr: 'Sana aktarılan bir giriş sayfası artık bilgisayarda fare ve klavyeyle çalışıyor: sayfaya tıkla ve yaz — yapıştırmak da olur — ve tekerlekle kaydır. Bir tıklama artık farenin kendi izinin arkasında beklemiyor. Bunun penceresi de bilgisayarda çok daha büyük: ekranından sayfanın gerektirdiği kadarını kaplar.',
      },
      {
        en: 'Devices: disconnecting several devices at once no longer fails for some of them. A disconnected device now also erases its data when its session had already expired, and a phone checks that the erase really took.',
        nl: 'Apparaten: meerdere apparaten tegelijk ontkoppelen mislukt niet meer voor een deel ervan. Een ontkoppeld apparaat wist zijn gegevens nu ook als zijn sessie al was verlopen, en een telefoon controleert of het wissen echt is gelukt.',
        tr: 'Cihazlar: birkaç cihazın bağlantısını aynı anda kesmek artık bazılarında başarısız olmuyor. Bağlantısı kesilen bir cihaz, oturumu çoktan dolmuş olsa da verilerini artık siliyor; telefon da silmenin gerçekten gerçekleştiğini denetliyor.',
      },
    ],
  },
  {
    version: '5.39.1',
    date: '2026-12-14',
    items: [
      {
        en: 'The iPhone app, opened after some hours away, could start by fetching all your spaces again and then say “Offline” — until it was installed again. A part of the app that did not load at such a start made it switch to a spare store. That part now loads together with the app itself, so this can no longer happen. If your iPhone still shows it, update the app to this version.',
        nl: 'De iPhone-app kon, als je hem na een paar uur weer opende, beginnen met al je spaces opnieuw ophalen en daarna “Offline” melden — tot je de app opnieuw installeerde. Een onderdeel van de app dat bij zo’n start niet laadde, liet hem overschakelen naar een reserveopslag. Dat onderdeel laadt nu samen met de app zelf, dus dit kan niet meer gebeuren. Zie je het nog op je iPhone, werk de app dan bij naar deze versie.',
        tr: 'iPhone uygulaması, birkaç saat sonra yeniden açıldığında tüm alanlarını baştan getirmeye başlayıp ardından “Çevrimdışı” diyebiliyordu — uygulama yeniden yüklenene kadar. Böyle bir açılışta yüklenmeyen bir uygulama parçası, uygulamanın yedek bir depoya geçmesine yol açıyordu. O parça artık uygulamanın kendisiyle birlikte yükleniyor; bu yüzden bu artık olamaz. iPhone’unda hâlâ görüyorsan uygulamayı bu sürüme güncelle.',
      },
      {
        en: 'A screen that did not load at the first try is asked for again before munni starts over, so a single hiccup no longer reloads the whole app.',
        nl: 'Een scherm dat bij de eerste poging niet laadde, wordt opnieuw opgevraagd voordat munni opnieuw begint; één hapering herlaadt dus niet meer de hele app.',
        tr: 'İlk denemede yüklenmeyen bir ekran, munni baştan başlamadan önce yeniden istenir; böylece tek bir takılma artık bütün uygulamayı yeniden yüklemez.',
      },
    ],
  },
  {
    version: '5.39.0',
    date: '2026-12-13',
    items: [
      {
        en: 'Scanning several receipts in a row: the receipt that opens after a scan now has “Scan another” at the bottom, so the camera comes straight back for the next one, and “Done” when you are through. Each receipt is kept as soon as it is read — there is nothing to save.',
        nl: 'Meerdere bonnetjes achter elkaar scannen: het bonnetje dat na een scan opent heeft nu onderaan “Nog een scannen”, zodat de camera meteen terugkomt voor het volgende, en “Klaar” als je alles hebt gehad. Elk bonnetje is bewaard zodra het gelezen is — opslaan hoeft niet.',
        tr: 'Art arda birkaç fiş taramak: taramadan sonra açılan fişin altında artık “Bir tane daha tara” var; kamera sıradaki fiş için hemen geri gelir, işin bitince de “Tamam”. Her fiş okunur okunmaz saklanır — kaydetmen gerekmez.',
      },
      {
        en: 'Loans: “no fixed payment” is now one of the repayment rhythms — choose “Flexible” next to Monthly, Yearly and Custom… — instead of a separate checkbox. On a phone the loan form also opens almost to the top of the screen, so more of its fields show without scrolling.',
        nl: 'Leningen: “geen vaste aflossing” is nu een van de aflossingsritmes — kies “Flexibel” naast Maandelijks, Jaarlijks en Anders… — in plaats van een apart vinkje. Op een telefoon opent het leningformulier ook bijna tot bovenaan het scherm, zodat er meer velden zichtbaar zijn zonder te scrollen.',
        tr: 'Krediler: “sabit ödeme yok” artık ayrı bir onay kutusu değil, geri ödeme düzenlerinden biri — Aylık, Yıllık ve Özel… seçeneklerinin yanında “Esnek”i seç. Telefonda kredi formu da neredeyse ekranın en üstüne kadar açılıyor; böylece kaydırmadan daha fazla alan görünüyor.',
      },
      {
        en: 'A browser that stayed on “Update munni to continue” however often you pressed Reload now gets the new version by itself: munni clears its stored app files (never your data or your sign-in) and loads again. The button also says that it is working.',
        nl: 'Een browser die op “Werk munni bij om verder te gaan” bleef staan, hoe vaak je ook op Herladen drukte, krijgt de nieuwe versie nu vanzelf: munni wist zijn opgeslagen app-bestanden (nooit je gegevens of je aanmelding) en laadt opnieuw. De knop laat ook zien dat hij bezig is.',
        tr: 'Yeniden yükle’ye kaç kez basarsan bas “Devam etmek için munni’yi güncelle” ekranında kalan bir tarayıcı artık yeni sürümü kendiliğinden alıyor: munni saklanan uygulama dosyalarını (verilerini ya da oturumunu asla değil) temizler ve yeniden yükler. Düğme de çalıştığını gösteriyor.',
      },
      {
        en: 'A payment to another account of yours is linked to its counter transaction without asking when there is no doubt: within three days, the one transaction there of exactly the same amount — the money arriving, or on a wallet such as PayPal the purchase it paid for. The review card shows it; tap the row to choose another or to leave it open.',
        nl: 'Een betaling naar een andere rekening van jou wordt zonder vragen aan haar tegentransactie gekoppeld als er geen twijfel is: binnen drie dagen de ene transactie daar van precies hetzelfde bedrag — het geld dat binnenkomt, of bij een wallet zoals PayPal de aankoop die ermee is betaald. De kaart bij Transacties beoordelen toont haar; tik op de regel om een andere te kiezen of haar open te laten.',
        tr: 'Başka bir hesabına yapılan ödeme, kuşku yoksa sormadan karşı işlemine bağlanır: üç gün içinde orada tam aynı tutardaki tek işlem — gelen para ya da PayPal gibi bir cüzdanda bu ödemeyle yapılan alışveriş. İşlem inceleme kartı onu gösterir; başka birini seçmek ya da açık bırakmak için satıra dokun.',
      },
      {
        en: '“Scanned before?” has “Look at that receipt”: see the receipt munni already keeps, picture and lines, before you say whether the new one is the same.',
        nl: '“Al eerder gescand?” heeft “Bekijk die bon”: bekijk de bon die munni al bewaart, met foto en regels, voordat je zegt of de nieuwe dezelfde is.',
        tr: '“Daha önce tarandı mı?” sorusunda “O fişe bak” var: yenisinin aynı olup olmadığını söylemeden önce munni’nin zaten sakladığı fişi, fotoğrafı ve satırlarıyla gör.',
      },
      {
        en: 'Linking a counter transaction or a reimbursed expense: the screen now also shows the date of the payment you are linking, next to its name and amount.',
        nl: 'Een tegentransactie of een vergoede uitgave koppelen: het scherm toont nu ook de datum van de betaling die je koppelt, naast haar naam en bedrag.',
        tr: 'Bir karşı işlemi ya da geri ödenen bir harcamayı bağlarken: ekran artık bağladığın ödemenin tarihini de adının ve tutarının yanında gösteriyor.',
      },
      {
        en: 'A first sign-in that has a lot to fetch no longer says “This is taking longer than it should” while its numbers keep moving; the message appears only when nothing has moved for 20 seconds.',
        nl: 'Een eerste aanmelding die veel moet ophalen zegt niet meer “Dit duurt langer dan zou moeten” zolang de tellers doorlopen; de melding verschijnt pas als er 20 seconden niets is bewogen.',
        tr: 'Getirecek çok şeyi olan bir ilk oturum açma, sayılar ilerlediği sürece artık “Bu, olması gerekenden uzun sürüyor” demiyor; mesaj yalnızca 20 saniye boyunca hiçbir şey ilerlemediğinde çıkıyor.',
      },
    ],
  },
  {
    version: '5.38.0',
    date: '2026-12-13',
    items: [
      {
        en: 'On an iPhone, iPad or Mac with Safari 18 or older (iOS 18 and before), a sync never finished since the last update and munni kept saying it was offline. That is fixed. Your changes were kept all along; nothing needs to be done again.',
        nl: 'Op een iPhone, iPad of Mac met Safari 18 of ouder (iOS 18 en eerder) kwam een synchronisatie sinds de vorige update nooit af, en munni bleef zeggen dat het offline was. Dat is opgelost. Je wijzigingen zijn al die tijd bewaard gebleven; je hoeft niets opnieuw te doen.',
        tr: 'Safari 18 veya daha eski bir sürümü olan iPhone, iPad ya da Mac’te (iOS 18 ve öncesi) son güncellemeden beri eşitleme hiç tamamlanmıyor, munni de çevrimdışı olduğunu söylemeyi sürdürüyordu. Bu düzeltildi. Değişikliklerin bu süre boyunca saklandı; hiçbir şeyi yeniden yapman gerekmiyor.',
      },
      {
        en: 'If syncing ever stops because of a fault in the app on your device, munni now says so, instead of “munni isn’t available right now”. Such a fault is reported to us by itself.',
        nl: 'Stopt het synchroniseren ooit door een fout in de app op je apparaat, dan zegt munni dat nu ook, in plaats van “munni is momenteel niet beschikbaar”. Zo’n fout wordt vanzelf aan ons gemeld.',
        tr: 'Eşitleme bir gün cihazındaki uygulamada oluşan bir hata yüzünden durursa, munni artık “munni şu anda kullanılamıyor” demek yerine bunu söylüyor. Böyle bir hata bize kendiliğinden bildirilir.',
      },
      {
        en: 'Global settings → Devices has “Start this device afresh”: it empties munni’s copy on that one device and fetches everything from the server again, after checking that nothing made there would be lost. You stay signed in, and the banner about a fault on your device leads there.',
        nl: 'Algemene instellingen → Apparaten heeft “Dit apparaat opnieuw laten beginnen”: het leegt de kopie van munni op dat ene apparaat en haalt alles opnieuw van de server, nadat is nagekeken dat er niets verloren gaat van wat daar is gemaakt. Je blijft aangemeld, en de melding over een fout op je apparaat brengt je erheen.',
        tr: 'Genel ayarlar → Cihazlar’da “Bu cihazı baştan başlat” var: orada yapılan hiçbir şeyin kaybolmayacağını kontrol ettikten sonra munni’nin o tek cihazdaki kopyasını boşaltır ve her şeyi sunucudan yeniden getirir. Oturumun açık kalır; cihazındaki bir hatayla ilgili bildirim de seni oraya götürür.',
      },
      {
        en: 'The phone app: a phone that once could not open its encrypted store and went on with a spare one now moves back by itself at a later start. It keeps its spare copy until the encrypted one has synced, and tries again later when the move does not work at once.',
        nl: 'De telefoon-app: een telefoon die zijn versleutelde opslag ooit niet kon openen en met een reserve verderging, gaat nu bij een latere start vanzelf terug. De reservekopie blijft bewaard tot de versleutelde heeft gesynchroniseerd, en lukt het niet meteen, dan probeert de telefoon het later opnieuw.',
        tr: 'Telefon uygulaması: şifreli deposunu bir kez açamayıp yedek bir depoyla devam eden telefon, artık sonraki bir açılışta kendiliğinden geri döner. Şifreli depo eşitlenene kadar yedek kopyasını saklar; taşıma hemen olmazsa daha sonra yeniden dener.',
      },
      {
        en: 'The iPhone and iPad app stays the same device when you delete it and install it again; until now every reinstall added one more row under Global settings → Devices. Each row there now says when it was connected, so leftover rows are easy to tell apart and disconnect.',
        nl: 'De iPhone- en iPad-app blijft hetzelfde apparaat als je hem verwijdert en opnieuw installeert; tot nu toe kwam er bij elke herinstallatie een regel bij onder Algemene instellingen → Apparaten. Elke regel zegt daar nu wanneer het apparaat is gekoppeld, zodat je overgebleven regels makkelijk herkent en kunt ontkoppelen.',
        tr: 'iPhone ve iPad uygulaması, silip yeniden yüklediğinde aynı cihaz olarak kalır; şimdiye kadar her yeniden yükleme Genel ayarlar → Cihazlar’a bir satır daha ekliyordu. Oradaki her satır artık cihazın ne zaman bağlandığını söylüyor; böylece geride kalan satırları kolayca ayırt edip bağlantılarını kesebilirsin.',
      },
      {
        en: 'Categorise by receipt has a new sheet. Tick the lines and tap Change category; one pill on top says how much of the payment is left, or that it is fully categorised. Nothing changes on the payment until you tap Apply to transaction, and leaving with changes you did not apply asks first.',
        nl: 'Categoriseer per bonregel heeft een nieuw venster. Vink de regels aan en tik op Categorie wijzigen; één label bovenaan zegt hoeveel van de betaling nog over is, of dat alles is gecategoriseerd. Aan de betaling verandert niets tot je op Toepassen op transactie tikt, en weggaan met wijzigingen die je niet hebt toegepast vraagt het eerst.',
        tr: 'Fişe göre kategorile’nin yeni bir penceresi var. Satırları işaretle ve Kategoriyi değiştir’e dokun; üstteki tek etiket ödemenin ne kadarının kaldığını ya da tamamının kategorilendiğini söyler. İşleme uygula’ya dokunana kadar ödemede hiçbir şey değişmez; uygulamadığın değişikliklerle çıkarken de önce sorulur.',
      },
    ],
  },
  {
    version: '5.37.0',
    date: '2026-12-11',
    items: [
      {
        en: 'Receipts: munni now categorises a receipt’s lines from its own list of categories and reads the receipt as a whole, so a line is understood by what stands around it. Every line keeps one answer that all your spaces see, and a product munni already knows gets its category without a new read.',
        nl: 'Bonnetjes: munni categoriseert de regels van een bonnetje nu vanuit zijn eigen lijst met categorieën en leest het bonnetje als geheel, zodat een regel wordt begrepen door wat eromheen staat. Elke regel houdt één antwoord dat al je spaces zien, en een product dat munni al kent krijgt zijn categorie zonder opnieuw te lezen.',
        tr: 'Fişler: munni artık bir fişin satırlarını kendi kategori listesinden kategorilendiriyor ve fişi bütün olarak okuyor; böylece bir satır, çevresindekilerle birlikte anlaşılıyor. Her satır, tüm alanlarının gördüğü tek bir yanıt taşır ve munni’nin zaten tanıdığı bir ürün, yeniden okunmadan kategorisini alır.',
      },
      {
        en: 'On a receipt the category now stands under the product’s name. A weight or a volume reads as what it is (0.75 kg, 330 ml), a count as 2×, and a discount shows the category of the product it comes off.',
        nl: 'Op een bonnetje staat de categorie nu onder de naam van het product. Een gewicht of een inhoud staat er zoals het is (0,75 kg, 330 ml), een aantal als 2×, en een korting toont de categorie van het product waar ze vanaf gaat.',
        tr: 'Fişte kategori artık ürün adının altında duruyor. Ağırlık ya da hacim olduğu gibi okunur (0,75 kg, 330 ml), adet 2× olarak; bir indirim de düşüldüğü ürünün kategorisini gösterir.',
      },
      {
        en: 'A cheap carrier bag goes with what it carried: bought with groceries it counts as groceries, bought with a toy as entertainment. A bag of 2.00 or more stays a purchase of its own.',
        nl: 'Een goedkope draagtas hoort bij wat erin zat: gekocht bij de boodschappen telt ze als boodschappen, gekocht bij speelgoed als entertainment. Een tas van 2,00 of meer blijft een aankoop op zich.',
        tr: 'Ucuz bir alışveriş poşeti, taşıdığı şeyle birlikte sayılır: market alışverişiyle alındıysa market, oyuncakla alındıysa eğlence. 2,00 ve üzeri bir çanta ayrı bir alışveriş olarak kalır.',
      },
      {
        en: 'An event can be in more than one space. “Share with another space” on the event’s page adds one; the event then lists the payments of every space, each with its space’s name, and counts each once. Tap a payment from another space to see its details.',
        nl: 'Een evenement kan in meer dan één space staan. “Delen met een andere space” op de pagina van het evenement voegt er een toe; het evenement toont dan de betalingen van elke space, elk met de naam van zijn space, en telt elke betaling één keer. Tik op een betaling uit een andere space om de details te zien.',
        tr: 'Bir etkinlik birden fazla alanda olabilir. Etkinliğin sayfasındaki “Başka bir alanla paylaş” bir alan ekler; etkinlik o zaman her alanın ödemelerini, her birini alanının adıyla listeler ve her ödemeyi bir kez sayar. Ayrıntılarını görmek için başka bir alandan gelen ödemeye dokun.',
      },
      {
        en: 'All accounts has “Merge into…” for two accounts that are really one, such as a file you imported and the account your bank fetches. You choose which one stays and from which day; nothing is deleted, and the merge can be taken apart again.',
        nl: 'Alle rekeningen heeft “Samenvoegen met…” voor twee rekeningen die eigenlijk één zijn, zoals een bestand dat je importeerde en de rekening die je bank ophaalt. Je kiest welke blijft en vanaf welke dag; er wordt niets verwijderd, en het samenvoegen kan weer ongedaan worden gemaakt.',
        tr: 'Tüm hesaplar’da, aslında tek olan iki hesap için “Şununla birleştir…” var; örneğin içe aktardığın bir dosya ile bankanın getirdiği hesap. Hangisinin kalacağını ve hangi günden itibaren olacağını sen seçersin; hiçbir şey silinmez ve birleştirme yeniden ayrılabilir.',
      },
      {
        en: 'Importing a file for an account your bank already fetches asks once: add only the older history to that account, or keep the file as a separate account.',
        nl: 'Een bestand importeren voor een rekening die je bank al ophaalt vraagt één keer: alleen de oudere geschiedenis aan die rekening toevoegen, of het bestand als aparte rekening bewaren.',
        tr: 'Bankanın zaten getirdiği bir hesap için dosya içe aktarırken bir kez sorulur: yalnızca eski geçmişi o hesaba ekle ya da dosyayı ayrı bir hesap olarak tut.',
      },
      {
        en: 'An account reached by two connections has one primary; the other stands by and takes over by itself when the primary ends. A card or wallet that looks like one you already have is asked about once: “Is this the same account as …?”',
        nl: 'Een rekening die via twee koppelingen binnenkomt heeft één primaire; de andere staat stand-by en neemt het vanzelf over als de primaire stopt. Bij een kaart of wallet die lijkt op een rekening die je al hebt, vraagt munni één keer: “Is dit dezelfde rekening als …?”',
        tr: 'İki bağlantıyla ulaşılan bir hesabın bir birincil bağlantısı olur; diğeri beklemede kalır ve birincil sona erdiğinde kendiliğinden devralır. Zaten sahip olduğun bir hesaba benzeyen kart ya da cüzdan için bir kez sorulur: “Bu, … ile aynı hesap mı?”',
      },
      {
        en: 'A shared account that nobody fetches any more says so to every member, and anyone who can sign in at the bank can reconnect it.',
        nl: 'Een gedeelde rekening die niemand meer ophaalt meldt dat aan elk lid, en iedereen die bij de bank kan inloggen kan haar opnieuw koppelen.',
        tr: 'Artık kimsenin getirmediği ortak bir hesap bunu her üyeye söyler ve bankada oturum açabilen herkes onu yeniden bağlayabilir.',
      },
      {
        en: 'A bank sync asks only for what is new since the last fetch, on every device. Older history a bank does not hand over waits, and “Fetch it at the next sync” asks for it again when you choose.',
        nl: 'Een banksynchronisatie vraagt alleen wat nieuw is sinds de laatste keer ophalen, op elk apparaat. Oudere geschiedenis die een bank niet meegeeft wacht, en “Haal die op bij de volgende synchronisatie” vraagt er opnieuw om wanneer jij dat kiest.',
        tr: 'Banka eşitlemesi, her cihazda yalnızca son getirmeden bu yana yeni olanı ister. Bankanın vermediği eski geçmiş bekler; “Bir sonraki eşitlemede al” ise sen istediğinde onu yeniden ister.',
      },
      {
        en: 'Transaction Review no longer ticks similar payments for you: Confirm files only the card in front of you unless you tick others yourself. Every card also starts with its searches and filters cleared.',
        nl: 'Transacties beoordelen vinkt vergelijkbare betalingen niet meer voor je aan: Bevestigen verwerkt alleen de kaart die voor je ligt, tenzij je zelf andere aanvinkt. Elke kaart begint ook met lege zoekvelden en filters.',
        tr: 'İşlem inceleme artık benzer ödemeleri senin yerine işaretlemiyor: Onayla, başkalarını kendin işaretlemedikçe yalnızca önündeki kartı işler. Her kart ayrıca aramaları ve filtreleri temizlenmiş olarak başlar.',
      },
      {
        en: 'A reimbursement picked on a review card shows its day, and the card’s amount shows at once what the link leaves: money that pays an expense back in full reads 0.00, with the original amount struck through under it.',
        nl: 'Een terugbetaling die je op een beoordelingskaart kiest toont haar dag, en het bedrag van de kaart laat meteen zien wat de koppeling overlaat: geld dat een uitgave volledig terugbetaalt staat op 0,00, met het oorspronkelijke bedrag doorgestreept eronder.',
        tr: 'İnceleme kartında seçilen bir geri ödeme gününü gösterir ve kartın tutarı, bağlantıdan geriye kalanı hemen gösterir: bir harcamayı tamamen geri ödeyen para 0,00 olarak görünür, asıl tutar altında üstü çizili durur.',
      },
      {
        en: 'A shop connection that still works is synced without first asking you to sign in again; the sign-in only comes when the shop itself asks for it.',
        nl: 'Een winkelkoppeling die nog werkt wordt gesynchroniseerd zonder je eerst opnieuw te laten inloggen; inloggen komt pas wanneer de winkel er zelf om vraagt.',
        tr: 'Hâlâ çalışan bir mağaza bağlantısı, önce yeniden oturum açman istenmeden eşitlenir; oturum açma yalnızca mağazanın kendisi istediğinde gelir.',
      },
    ],
  },
  {
    version: '5.36.0',
    date: '2026-12-11',
    items: [
      {
        en: 'A receipt can have several pictures: take or pick more than one and munni reads them as one receipt. A picture can be retaken or replaced afterwards, from the receipt’s own screen.',
        nl: 'Een bonnetje kan meerdere foto’s hebben: maak of kies er meer dan één en munni leest ze als één bonnetje. Een foto kan later opnieuw gemaakt of vervangen worden, op het scherm van het bonnetje zelf.',
        tr: 'Bir fişin birden fazla fotoğrafı olabilir: birden fazla çek ya da seç, munni hepsini tek fiş olarak okur. Bir fotoğraf sonradan fişin kendi ekranından yeniden çekilebilir ya da değiştirilebilir.',
      },
      {
        en: 'Scanning the same receipt twice no longer keeps it twice. munni says “Already scanned”, and a better second picture improves the receipt you already have.',
        nl: 'Hetzelfde bonnetje twee keer scannen bewaart het niet meer dubbel. munni meldt “Al gescand”, en een betere tweede foto verbetert het bonnetje dat je al had.',
        tr: 'Aynı fişi iki kez taramak artık onu iki kez saklamaz. munni “Zaten tarandı” der ve daha iyi çekilmiş ikinci fotoğraf, elindeki fişi iyileştirir.',
      },
      {
        en: 'More receipt lines get a category. Where none fits, the receipt says so, and a line the reader skipped is asked again by itself.',
        nl: 'Meer regels van een bonnetje krijgen een categorie. Waar er geen past, zegt het bonnetje dat, en een regel die de lezer oversloeg wordt vanzelf opnieuw gevraagd.',
        tr: 'Fiş satırlarının daha fazlası kategori alıyor. Hiçbiri uymadığında fiş bunu söyler; okuyucunun atladığı bir satır kendiliğinden yeniden sorulur.',
      },
      {
        en: 'Transaction Review: you can pick the payment a refund belongs to and set the categories of a receipt’s lines right there. Splitting a payment keeps everything it had, its receipt included.',
        nl: 'Transacties beoordelen: je kunt daar meteen kiezen bij welke betaling een terugbetaling hoort en de categorieën van de regels van een bonnetje instellen. Een betaling splitsen behoudt alles wat ze had, ook het bonnetje.',
        tr: 'İşlem inceleme: bir geri ödemenin hangi ödemeye ait olduğunu seçebilir ve bir fişin satırlarının kategorilerini hemen orada ayarlayabilirsin. Bir ödemeyi bölmek, fişi dahil sahip olduğu her şeyi korur.',
      },
      {
        en: 'The Activity history says more about receipts: the shop a scan was from, and the payment a receipt was attached to or taken off.',
        nl: 'De activiteitsgeschiedenis zegt meer over bonnetjes: van welke winkel een scan was, en aan welke betaling een bonnetje is gekoppeld of waarvan het is losgemaakt.',
        tr: 'Etkinlik geçmişi, fişler hakkında daha fazlasını söylüyor: bir taramanın hangi mağazadan olduğunu ve bir fişin hangi ödemeye eklendiğini ya da hangisinden çıkarıldığını.',
      },
      {
        en: 'Home’s “Sync now” lists only the connections that need you; the others sync by themselves. Approving a sign-in in your bank’s app needs no tap in munni any more: it notices by itself.',
        nl: '“Nu synchroniseren” op Start toont alleen de koppelingen die jou nodig hebben; de andere synchroniseren vanzelf. Een aanmelding goedkeuren in de app van je bank vraagt geen tik meer in munni: munni merkt het zelf.',
        tr: 'Ana sayfadaki “Şimdi eşitle” yalnızca sana ihtiyaç duyan bağlantıları listeler; diğerleri kendiliğinden eşitlenir. Bankanın uygulamasında bir girişi onaylamak artık munni’de dokunma gerektirmez: munni bunu kendisi fark eder.',
      },
      {
        en: 'Banks connected through Enable Banking or GoCardless are fetched by munni itself a few times a day, within what those banks allow; they no longer have a “Sync now”.',
        nl: 'Banken die via Enable Banking of GoCardless zijn gekoppeld haalt munni zelf een paar keer per dag op, binnen wat die banken toestaan; ze hebben geen “Nu synchroniseren” meer.',
        tr: 'Enable Banking ya da GoCardless üzerinden bağlanan bankaları munni, o bankaların izin verdiği ölçüde günde birkaç kez kendisi getirir; artık “Şimdi eşitle” seçenekleri yok.',
      },
      {
        en: 'Devices: disconnecting a device now ends that device’s sign-in for good, and “Disconnect all other devices” does it for all but the one in your hand. Settings has “Two-step verification”: an authenticator app or a passkey beside your password.',
        nl: 'Apparaten: een apparaat ontkoppelen beëindigt nu de aanmelding van dat apparaat voorgoed, en “Alle andere apparaten ontkoppelen” doet dat voor alles behalve het apparaat in je hand. Instellingen heeft “Tweestapsverificatie”: een authenticator-app of een passkey naast je wachtwoord.',
        tr: 'Cihazlar: bir cihazı ayırmak artık o cihazın oturumunu kalıcı olarak sonlandırır; “Diğer tüm cihazları ayır” ise elindeki dışındaki hepsi için bunu yapar. Ayarlarda “İki adımlı doğrulama” var: parolanın yanında bir doğrulama uygulaması ya da geçiş anahtarı.',
      },
      {
        en: 'Sharing is stricter. A member who can only read a space sees an attached account from the space’s start date and nothing older; owners and contributors still see all of it. Someone removed from a household or an event stays out, and only an owner can take out an account someone else added.',
        nl: 'Delen is strikter. Een lid dat een space alleen kan lezen ziet een gekoppelde rekening vanaf de startdatum van de space en niets ouders; eigenaren en bijdragers zien nog steeds alles. Wie uit een huishouden of een evenement is verwijderd blijft buiten, en alleen een eigenaar kan een rekening weghalen die iemand anders heeft toegevoegd.',
        tr: 'Paylaşım daha sıkı. Bir alanı yalnızca okuyabilen üye, eklenmiş bir hesabı alanın başlangıç tarihinden itibaren görür, daha eskisini görmez; sahipler ve katkıda bulunanlar yine tamamını görür. Bir haneden ya da etkinlikten çıkarılan kişi dışarıda kalır ve başkasının eklediği bir hesabı yalnızca bir sahip çıkarabilir.',
      },
    ],
  },
  {
    version: '5.35.0',
    date: '2026-12-01',
    items: [
      {
        en: 'A photographed receipt in another currency (a bill in pounds, paid in euros) is now matched to its payment through that day’s exchange rate, and its lines are carried over to the amount you paid.',
        nl: 'Een gefotografeerde bon in een andere valuta (een rekening in ponden, betaald in euro’s) wordt nu via de wisselkoers van die dag aan de betaling gekoppeld, en de regels worden omgerekend naar het bedrag dat je betaalde.',
        tr: 'Başka para biriminde fotoğraflanan bir fiş (sterlin cinsinden, euro ile ödenmiş bir hesap) artık o günün döviz kuruyla ödemesiyle eşleştiriliyor ve satırları ödediğin tutara göre uyarlanıyor.',
      },
      {
        en: 'Eating out has a new category, Tips & Service Charge. A receipt photo files a tip or a service-charge line there by itself.',
        nl: 'Horeca heeft een nieuwe categorie: Fooi & Servicekosten. Een foto van een bon zet een fooi of een regel servicekosten daar vanzelf onder.',
        tr: 'Dışarıda yeme içme altında yeni bir kategori var: Bahşiş & Servis ücreti. Bir fiş fotoğrafı, bahşiş ya da servis ücreti satırını kendiliğinden oraya koyar.',
      },
      {
        en: 'A payment split over several categories now shows each category with its main: “Meat · Groceries”. A main’s “Other” is shown as the main itself, so “Groceries” instead of “Other”.',
        nl: 'Een betaling die over meerdere categorieën is verdeeld toont nu bij elke categorie de hoofdcategorie: “Vlees · Boodschappen”. “Overig” van een hoofdcategorie wordt als de hoofdcategorie zelf getoond: “Boodschappen” in plaats van “Overig”.',
        tr: 'Birkaç kategoriye bölünmüş bir ödeme artık her kategoriyi ana kategorisiyle gösterir: “Et · Market”. Bir ana kategorinin “Diğer”i ana kategorinin kendisi olarak gösterilir: “Diğer” yerine “Market”.',
      },
      {
        en: 'Planning: after Start over the start screen offers “Carry over from …”: the last plan’s subjects with what was set aside before, as a new period begins by itself. A new sandbox can begin that way too, or as a copy of your plan.',
        nl: 'Plannen: na “Opnieuw beginnen” biedt het beginscherm van het plan “Overnemen uit …”: de onderwerpen van het vorige plan met wat eerder opzij is gezet, zoals een nieuwe periode vanzelf begint. Een nieuwe zandbak kan ook zo beginnen, of als kopie van je plan.',
        tr: 'Planlama: “Baştan başla”dan sonra başlangıç ekranı “… döneminden devral” seçeneğini sunar: son planın konuları, önceden ayrılanla birlikte; yeni bir dönemin kendiliğinden başladığı gibi. Yeni bir deneme de böyle başlayabilir ya da planının kopyası olarak.',
      },
      {
        en: 'Planning: when Spread out and Catch up ask for the same amount, the Funding plan no longer offers a choice. It says Spread out, on pace.',
        nl: 'Plannen: vragen Verdelen en Inhalen hetzelfde bedrag, dan biedt het Spaarplan geen keuze meer. Er staat Verdelen, op schema.',
        tr: 'Planlama: Yay ve Arayı kapat aynı tutarı istediğinde Biriktirme planı artık seçim sunmaz. Yay yazar; plana uygun.',
      },
    ],
  },
  {
    version: '5.34.1',
    date: '2026-11-30',
    items: [
      {
        en: 'Connections: a sign-in or a sync whose browser stopped answering could go on for hours and keep every sign-in and receipt sync after it waiting until they failed. Such a run now ends by itself with an error, and the ones after it go ahead.',
        nl: 'Koppelingen: inloggen of een synchronisatie waarvan de browser niet meer antwoordde kon urenlang doorlopen en hield dan elke volgende inlogpoging en synchronisatie van bonnen op tot die mislukte. Zo’n poging stopt nu vanzelf met een foutmelding, en de volgende gaan gewoon door.',
        tr: 'Bağlantılar: tarayıcısı yanıt vermeyi bırakan bir giriş ya da eşitleme saatlerce sürebiliyor ve ardından gelen her girişi ve fiş eşitlemesini başarısız olana dek bekletiyordu. Böyle bir deneme artık bir hatayla kendiliğinden sona eriyor ve sonrakiler devam ediyor.',
      },
    ],
  },
  {
    version: '5.34.0',
    date: '2026-11-27',
    items: [
      {
        en: 'New transactions are filled in the moment they arrive: munni writes the category, the account on the other side (with the counter transaction), the recurring cost, the event and the fitting receipt straight into the transaction, also for reserved charges. They count in your budgets and plan at once and still wait in the review for your yes. Correct one and what was filled is taken back; what you change yourself is never overwritten.',
        nl: 'Nieuwe transacties worden ingevuld zodra ze binnenkomen: munni schrijft de categorie, de rekening aan de andere kant (met de tegentransactie), de terugkerende kosten, het evenement en de passende bon direct in de transactie, ook bij gereserveerde bedragen. Ze tellen meteen mee in je budgetten en je plan en wachten nog steeds in de beoordeling op je akkoord. Verbeter je er een, dan wordt het ingevulde teruggedraaid; wat je zelf wijzigt wordt nooit overschreven.',
        tr: 'Yeni işlemler geldikleri anda doldurulur: munni kategoriyi, karşı taraftaki hesabı (karşı işlemle birlikte), düzenli ödemeyi, etkinliği ve uyan fişi doğrudan işleme yazar; rezerve tutarlar için de. Bütçelerinde ve planında hemen sayılırlar ve onayın için incelemede beklemeye devam ederler. Birini düzeltirsen doldurulan geri alınır; kendi değiştirdiğinin üzerine asla yazılmaz.',
      },
    ],
  },
  {
    version: '5.33.0',
    date: '2026-11-27',
    items: [
      {
        en: 'Planning: a subject now opens on a page of its own. It shows the amount set aside, what that leaves in the pool, and three actions: Back to pool, Fill to target and Cover from…. Nothing changes until you tap Save changes.',
        nl: 'Plannen: een onderwerp opent nu op een eigen pagina. Je ziet het bedrag dat opzij staat, wat er dan in de pot overblijft, en drie acties: Terug naar pot, Vul tot doelbedrag en Dekken uit…. Er verandert niets tot je op Wijzigingen opslaan tikt.',
        tr: 'Planlama: bir konu artık kendi sayfasında açılıyor. Ayrılan tutarı, havuzda ne kaldığını ve üç eylemi görürsün: Havuza geri al, Hedefe kadar doldur ve Şuradan karşıla…. Değişiklikleri kaydet’e dokunana kadar hiçbir şey değişmez.',
      },
      {
        en: 'Planning: the Funding plan (Spread out or Catch up) now also works for loan payments, goals and events that are paid in a later period, and the choice moves with the subject into the next period. Start over now really starts with nothing funded: only a plan that a new period carried over keeps what was set aside before.',
        nl: 'Plannen: het Spaarplan (Verdelen of Inhalen) werkt nu ook voor aflossingen, doelen en evenementen die in een latere periode betaald worden, en de keuze gaat met het onderwerp mee naar de volgende periode. “Opnieuw beginnen” begint nu echt met niets gevuld: alleen een plan dat een nieuwe periode zelf overnam houdt wat eerder opzij was gezet.',
        tr: 'Planlama: Biriktirme planı (Yay ya da Arayı kapat) artık sonraki bir dönemde ödenen kredi taksitleri, hedefler ve etkinlikler için de var; seçim konuyla birlikte sonraki döneme geçer. “Baştan başla” artık gerçekten sıfırdan başlar: yalnızca yeni dönemin kendiliğinden devraldığı plan önceden ayrılanı tutar.',
      },
      {
        en: 'Your own settings now follow your account: language, appearance, Week starts on, Hide sensitive figures, Hide tips and the receipt choices are the same on every device you sign in on.',
        nl: 'Je eigen instellingen volgen nu je account: taal, weergave, Week begint op, Gevoelige bedragen verbergen, Tips verbergen en de bonkeuzes zijn gelijk op elk apparaat waarop je inlogt.',
        tr: 'Kendi ayarların artık hesabını izliyor: dil, görünüm, Hafta başlangıcı, Hassas tutarları gizle, İpuçlarını gizle ve fiş seçimleri giriş yaptığın her cihazda aynı.',
      },
      {
        en: 'Debts: loans you marked paid off fold away under “Paid off this year”, and leave the list when the year is over. The payoff planner’s chart names its amounts on a scale at the left, and its year labels no longer run into each other.',
        nl: 'Schulden: leningen die je als afgelost markeerde staan ingeklapt onder “Dit jaar afgelost” en verdwijnen uit de lijst als het jaar voorbij is. De grafiek van de aflosplanner toont zijn bedragen op een schaal links, en de jaartallen lopen niet meer in elkaar.',
        tr: 'Borçlar: ödendi olarak işaretlediğin krediler “Bu yıl ödenenler” altında katlanır ve yıl bitince listeden çıkar. Borç ödeme planının grafiği tutarlarını solda bir ölçekte gösterir; yıl etiketleri artık birbirine girmez.',
      },
      {
        en: 'Loans: when a loan is paid back more than it owed, munni says so. A payment larger than what its loan still owes warns you in the review and in “Add payment”, before you confirm. Afterwards the loan’s card and page read “Paid back … too much”, and the payment that went past zero is marked.',
        nl: 'Schulden: als je een lening verder aflost dan je schuldig was, zegt munni dat. Een betaling die groter is dan wat de lening nog open heeft staan, waarschuwt je bij het beoordelen en bij “Betaling toevoegen”, voordat je bevestigt. Daarna lees je op de kaart en de pagina van de lening “… te veel afgelost”, en de betaling die door nul ging is gemarkeerd.',
        tr: 'Borçlar: bir krediyi borcundan fazla geri ödediğinde munni bunu söyler. Kredinin kalan borcundan büyük bir ödeme, incelemede ve “Ödeme ekle”de, sen onaylamadan önce uyarır. Sonrasında kredinin kartında ve sayfasında “… fazla geri ödendi” yazar ve sıfırı geçen ödeme işaretlenir.',
      },
      {
        en: 'Transfers, savings and loan payments now show a “Money movement” on their page: From → To, with the account this transaction is on in green. Tap the other side, or Change, to pick another counterparty.',
        nl: 'Overboekingen, spaarstortingen en aflossingen tonen nu een “Geldbeweging” op hun pagina: Van → Naar, met de rekening van deze transactie in het groen. Tik op de andere kant, of op Wijzig, om een andere tegenpartij te kiezen.',
        tr: 'Transferler, birikimler ve kredi ödemeleri artık sayfalarında bir “Para hareketi” gösteriyor: Kaynak → Hedef; bu işlemin bulunduğu hesap yeşil. Başka bir karşı taraf seçmek için diğer tarafa ya da Değiştir’e dokun.',
      },
    ],
  },
  {
    version: '5.32.0',
    date: '2026-11-26',
    items: [
      {
        en: 'Trends has a Recurring tab: your recurring costs over the year, month by month, for this year and the next. New graph makes a chart that leaves costs out — only fixed costs or only subscriptions, only luxury or no luxury, and the categories you keep ticked.',
        nl: 'Trends heeft een tabblad Terugkerend: je terugkerende kosten over het jaar, per maand, voor dit jaar en volgend jaar. Met Nieuwe grafiek maak je een grafiek die kosten weglaat — alleen vaste lasten of alleen abonnementen, alleen luxe of geen luxe, en de categorieën die je aangevinkt laat.',
        tr: 'Eğilimler’de artık Yinelenen sekmesi var: yinelenen giderlerin yıl boyunca, ay ay, bu yıl ve gelecek yıl için. Yeni grafik bazı giderleri dışarıda bırakan bir grafik oluşturur — yalnızca sabit giderler ya da yalnızca abonelikler, yalnızca lüks ya da lüks hariç, ve işaretli bıraktığın kategoriler.',
      },
      {
        en: 'Planning: the bar of a subject now shows where its money stands — deep green for what is spent, light green for what is still there, bare where the target is not funded yet and red for spending beyond the funding. The row says “spent … · … left”, and the subject’s sheet names each part with its amount.',
        nl: 'Plannen: de balk van een onderwerp laat nu zien waar het geld staat — donkergroen voor wat besteed is, lichtgroen voor wat er nog is, leeg waar het doel nog niet gedekt is en rood voor uitgaven boven wat je opzij had gezet. De regel zegt “besteed … · nog …”, en het scherm van het onderwerp noemt elk deel met zijn bedrag.',
        tr: 'Planlama: bir konunun çubuğu artık paranın nerede durduğunu gösteriyor — koyu yeşil harcanan, açık yeşil hâlâ duran, boş kısım henüz ayrılmamış hedef, kırmızı ise ayrılanın ötesindeki harcama. Satırda “harcanan … · … kaldı” yazar; konunun ekranı her parçayı tutarıyla adlandırır.',
      },
      {
        en: 'Planning: a bill that is not due every period — a yearly insurance, say — can be set aside two ways, in its subject’s sheet. “Spread what is left” divides what is still to save over the periods until it is due. “Catch up” asks at once for everything the periods so far would have put by, then one even share a period. munni remembers the choice with the bill, also when you start a plan over.',
        nl: 'Plannen: een rekening die niet elke periode komt — een jaarlijkse verzekering bijvoorbeeld — kun je op twee manieren opzijzetten, in het scherm van het onderwerp. “Verdeel wat nog moet” deelt wat je nog moet sparen over de periodes tot de betaling. “Inhalen” vraagt in één keer alles wat de periodes tot nu toe opzij hadden gezet, en daarna elke periode één gelijk deel. munni onthoudt de keuze bij de rekening, ook als je een planning opnieuw begint.',
        tr: 'Planlama: her dönem ödenmeyen bir fatura — örneğin yıllık sigorta — konunun ekranında iki şekilde ayrılabilir. “Kalanı böl”, biriktirilecek tutarı ödemeye kadar olan dönemlere böler. “Arayı kapat”, şimdiye kadarki dönemlerin ayırmış olacağı her şeyi bir kerede, sonra her dönem tek bir eşit pay ister. munni bu seçimi faturayla birlikte hatırlar; planı baştan başlatsan da.',
      },
      {
        en: 'Accounts: where the bank itself says what an account is — a savings account, a credit card or a loan at ING or ASN, your DUO study debt — it is attached to a space as that type. The other types stay in view, switched off.',
        nl: 'Rekeningen: waar de bank zelf zegt wat een rekening is — een spaarrekening, creditcard of lening bij ING of ASN, je DUO-studieschuld — wordt hij als dat type aan een space gekoppeld. De andere types blijven in beeld, uitgeschakeld.',
        tr: 'Hesaplar: bankanın kendisi bir hesabın ne olduğunu söylüyorsa — ING ya da ASN’de bir birikim hesabı, kredi kartı ya da kredi, DUO öğrenim borcun — hesap bir alana o türle bağlanır. Diğer türler görünür kalır ama kapalıdır.',
      },
      {
        en: 'Trends: switching a card’s tab slides the old view out and the new one in. Splits: the “Regular events” list labels archived events and lets you preview an event before you tick it. Debts: on an iPhone the “Paid off by” month sits in the middle of its field.',
        nl: 'Trends: wissel je van tabblad op een kaart, dan schuift de oude weergave weg en de nieuwe erin. Splits: de lijst “Gewone evenementen” markeert gearchiveerde evenementen en laat je een evenement bekijken voordat je het aanvinkt. Schulden: op een iPhone staat de maand bij “Afbetaald in” in het midden van het veld.',
        tr: 'Eğilimler: bir kartta sekme değiştirince eski görünüm kayarak çıkar, yenisi kayarak girer. Bölüşmeler: “Normal etkinlikler” listesi arşivlenmiş etkinlikleri etiketler ve işaretlemeden önce etkinliğe göz atmanı sağlar. Borçlar: iPhone’da “Bitiş ayı” alanındaki ay, alanın ortasında durur.',
      },
    ],
  },
  {
    version: '5.31.0',
    date: '2026-11-24',
    items: [
      {
        en: 'A receipt now lives in one place. A shop you pick for a space is shared with it: everyone in that space sees the shop’s receipts and can put them on transactions, and Receipts marks each one “Global” or “This space”. Your scanned receipts are shared the same way, under Global settings → All your receipts. Every transaction that had a receipt still has it.',
        nl: 'Een bonnetje staat nu op één plek. Een winkel die je voor een space kiest wordt ermee gedeeld: iedereen in die space ziet de bonnetjes van de winkel en kan ze aan transacties hangen, en Bonnetjes markeert elk bonnetje als “Algemeen” of “Deze space”. Je gescande bonnetjes deel je op dezelfde manier, onder Algemene instellingen → Al je bonnetjes. Elke transactie die een bonnetje had, heeft het nog.',
        tr: 'Bir fiş artık tek bir yerde duruyor. Bir alan için seçtiğin mağaza o alanla paylaşılır: alandaki herkes mağazanın fişlerini görür ve işlemlere bağlayabilir; Fişler ekranı her fişi “Genel” ya da “Bu alan” olarak işaretler. Taradığın fişler de aynı şekilde, Genel ayarlar → Tüm fişlerin altından paylaşılır. Fişi olan her işlemin fişi yerinde.',
      },
      {
        en: 'Before receipts go, munni says what it costs: deleting a receipt, removing a shop or no longer sharing it with a space tells you how many transactions lose their receipt.',
        nl: 'Voordat bonnetjes verdwijnen zegt munni wat het kost: bij het verwijderen van een bonnetje, het verwijderen van een winkel of het stoppen met delen lees je hoeveel transacties hun bonnetje verliezen.',
        tr: 'Fişler gitmeden önce munni bunun neye mal olacağını söyler: bir fişi silerken, bir mağazayı kaldırırken ya da bir alanla paylaşımı durdururken kaç işlemin fişini kaybedeceğini görürsün.',
      },
      {
        en: 'Global settings → All your receipts → “Photo after a reading”: keep the photo, delete it once you use its lines, or have it deleted by itself when the lines add up to the printed total. A read photo also has “Delete the photo” on its receipt; the lines stay.',
        nl: 'Algemene instellingen → Al je bonnetjes → “Foto na het lezen”: bewaar de foto, verwijder hem zodra je de regels gebruikt, of laat hem vanzelf verwijderen als de regels optellen tot het geprinte totaal. Een gelezen foto heeft ook “Foto verwijderen” bij het bonnetje; de regels blijven.',
        tr: 'Genel ayarlar → Tüm fişlerin → “Okumadan sonra fotoğraf”: fotoğrafı sakla, satırlarını kullandığında sil ya da satırlar yazılı toplama eşit çıktığında kendiliğinden silinsin. Okunmuş bir fotoğrafın fişinde “Fotoğrafı sil” de var; satırlar kalır.',
      },
      {
        en: 'Receipts from your shops can get categories too: “Suggest categories for the lines” on a receipt, “Categorise the receipts you have” for all of them, or “Categorise new fetched receipts” to have it done as they arrive. Only line names are sent, and a name that was answered once is not sent again.',
        nl: 'Bonnetjes van je winkels kunnen nu ook categorieën krijgen: “Categorieën voorstellen voor de regels” bij een bonnetje, “De bonnetjes die je hebt categoriseren” voor allemaal, of “Nieuwe opgehaalde bonnetjes categoriseren” om het te laten doen zodra ze binnenkomen. Alleen regelnamen worden verstuurd, en een naam die al eens is beantwoord gaat niet opnieuw.',
        tr: 'Mağazalarından gelen fişler de kategori alabilir: bir fişte “Satırlar için kategori öner”, hepsi için “Elindeki fişleri kategorile”, ya da geldikçe yapılması için “Yeni alınan fişleri kategorile”. Yalnızca satır adları gönderilir; bir kez yanıtlanan ad yeniden gönderilmez.',
      },
      {
        en: 'Scan a receipt from the app icon: hold the icon and pick “Scan a receipt”. The camera opens at once and the photo joins your scanned receipts.',
        nl: 'Scan een bonnetje vanaf het app-icoon: houd het icoon ingedrukt en kies “Scan a receipt”. De camera opent direct en de foto komt bij je gescande bonnetjes.',
        tr: 'Uygulama simgesinden fiş tara: simgeye basılı tut ve “Scan a receipt” seçeneğini seç. Kamera hemen açılır ve fotoğraf taradığın fişlere eklenir.',
      },
    ],
  },
  {
    version: '5.30.0',
    date: '2026-11-24',
    items: [
      {
        en: 'Receipts are listed by day like your transactions, with a chip per shop and one for “Scanned”. Global settings → “All your receipts” holds everything your shops handed over and what you scanned, and “Read new photos automatically” reads a receipt photo the moment you take it. A transaction shows its receipt’s lines, each with main and sub category, and “Apply categories” files it by the lines you tick; a transaction you already verified keeps its category until you do.',
        nl: 'Bonnetjes staan per dag zoals je transacties, met een chip per winkel en een voor “Gescand”. Algemene instellingen → “Al je bonnetjes” bevat alles wat je winkels hebben aangeleverd en wat je hebt gescand, en “Nieuwe foto’s automatisch lezen” leest een foto van een bonnetje zodra je hem maakt. Een transactie toont de regels van haar bonnetje, elk met hoofd- en subcategorie, en “Categorieën toepassen” boekt haar op de regels die je aanvinkt; een transactie die je al hebt gecontroleerd houdt haar categorie tot je dat doet.',
        tr: 'Fişler, işlemlerin gibi güne göre listeleniyor; her mağaza için bir etiket ve bir de “Taranan” etiketi var. Genel ayarlar → “Tüm fişlerin”, mağazalarının verdiği her şeyi ve taradıklarını bir arada tutar; “Yeni fotoğrafları otomatik oku” ise fiş fotoğrafını çektiğin anda okur. Bir işlem, fişinin satırlarını ana ve alt kategorisiyle gösterir; “Kategorileri uygula” işlemi işaretlediğin satırlara göre işler. Zaten incelediğin bir işlem, sen bunu yapana kadar kategorisini korur.',
      },
      {
        en: 'Trends: a slider under the line charts reads any day, and stays where you leave it. On the graph itself a swipe scrolls the page; rest your finger for a moment to read the day under it.',
        nl: 'Trends: een schuif onder de lijngrafieken leest elke dag af en blijft staan waar je hem laat. Op de grafiek zelf scrolt een veeg de pagina; laat je vinger even rusten om de dag eronder af te lezen.',
        tr: 'Eğilimler: çizgi grafiklerin altındaki sürgü her günü okur ve bıraktığın yerde kalır. Grafiğin üzerinde kaydırmak sayfayı kaydırır; altındaki günü okumak için parmağını bir an beklet.',
      },
      {
        en: 'Loans: a loan can have “No fixed payment” for money you pay back whenever, and “Add payment” on a loan fills in Repaid or Borrowed from the sign of the amount.',
        nl: 'Leningen: een lening kan “Geen vaste aflossing” hebben voor geld dat je terugbetaalt wanneer het uitkomt, en “Betaling toevoegen” bij een lening vult Afgelost of Geleend in aan de hand van het teken van het bedrag.',
        tr: 'Krediler: istediğin zaman geri ödediğin para için bir kredide “Sabit ödeme yok” seçilebilir; bir kredideki “Ödeme ekle”, tutarın işaretine göre Ödenen ya da Borç alınan kategorisini doldurur.',
      },
      {
        en: 'A transaction’s title is shown in full, in lists and on its own screen. A recurring cost charged a different amount once no longer reads as a price change, and a real change stops being flagged after three payments at the new price.',
        nl: 'De titel van een transactie staat er volledig, in lijsten en op haar eigen scherm. Terugkerende kosten die één keer een ander bedrag hadden gelden niet meer als prijswijziging, en een echte wijziging wordt na drie betalingen tegen de nieuwe prijs niet meer gemeld.',
        tr: 'Bir işlemin başlığı listelerde ve kendi ekranında tam olarak gösteriliyor. Bir kez farklı tutarda tahsil edilen düzenli bir ödeme artık fiyat değişikliği sayılmıyor; gerçek bir değişiklik de yeni fiyattan üç ödemeden sonra işaretlenmiyor.',
      },
      {
        en: 'Devices: the list refreshes, and several devices can be disconnected in one go. A device you disconnected can sign in again; it used to be refused every time. Switching the app lock or “Hide sensitive figures” off now asks for your face or fingerprint first, with the PIN beside it.',
        nl: 'Apparaten: de lijst ververst, en je kunt meerdere apparaten in één keer ontkoppelen. Een apparaat dat je hebt ontkoppeld kan weer inloggen; dat werd eerder elke keer geweigerd. De app-vergrendeling of “Gevoelige bedragen verbergen” uitzetten vraagt nu eerst om je gezicht of vingerafdruk, met de pincode ernaast.',
        tr: 'Cihazlar: liste yenileniyor ve birden çok cihazın bağlantısı tek seferde kesilebiliyor. Bağlantısını kestiğin bir cihaz yeniden oturum açabilir; önceden her seferinde reddediliyordu. Uygulama kilidini ya da “Hassas tutarları gizle”yi kapatmak artık önce yüzünü ya da parmak izini soruyor, PIN de yanında duruyor.',
      },
    ],
  },
  {
    version: '5.29.0',
    date: '2026-11-21',
    items: [
      {
        en: 'Albert Heijn, Amazon, bol.com, Coolblue, Jumbo, Lidl and MediaMarkt each count as one shop, however your bank spells the payment: with a branch number, a town or a short name such as “AMZN Mktp”. Remembered titles and categories and your recurring costs follow by themselves. Amazon Prime stays a shop of its own.',
        nl: 'Albert Heijn, Amazon, bol.com, Coolblue, Jumbo, Lidl en MediaMarkt tellen elk als één winkel, hoe je bank de betaling ook schrijft: met een filiaalnummer, een plaats of een korte naam zoals “AMZN Mktp”. Onthouden titels en categorieën en je terugkerende kosten gaan vanzelf mee. Amazon Prime blijft een eigen winkel.',
        tr: 'Albert Heijn, Amazon, bol.com, Coolblue, Jumbo, Lidl ve MediaMarkt, bankan ödemeyi nasıl yazarsa yazsın tek bir mağaza sayılır: şube numarasıyla, şehir adıyla ya da “AMZN Mktp” gibi kısa bir adla. Hatırlanan başlıklar ve kategoriler ile düzenli ödemelerin kendiliğinden uyum sağlar. Amazon Prime ayrı bir mağaza olarak kalır.',
      },
      {
        en: 'In an event an expense that was paid back is one row with a “Linked” mark. “Show linked separately” brings the payment that paid it back into the list again.',
        nl: 'In een gebeurtenis is een uitgave die is terugbetaald één regel met het merkje “Gekoppeld”. “Gekoppelde apart tonen” zet de betaling waarmee ze is terugbetaald weer in de lijst.',
        tr: 'Bir etkinlikte geri ödenmiş bir harcama, “Bağlantılı” işaretiyle tek satırda durur. “Bağlantılıları ayrı göster”, onu geri ödeyen ödemeyi yeniden listeye getirir.',
      },
      {
        en: 'Home in a desktop window: a block is one card, without a second frame inside it.',
        nl: 'Het scherm Start in een desktopvenster: een blok is één kaart, zonder een tweede kader erin.',
        tr: 'Masaüstü penceresinde Ana sayfa: her blok tek bir karttır, içinde ikinci bir çerçeve yoktur.',
      },
      {
        en: 'Portfolio reads “Coming soon” until it is finished. The demo still shows it.',
        nl: 'Portefeuille toont “Binnenkort beschikbaar” tot het af is. De demo laat het nog wel zien.',
        tr: 'Portföy, tamamlanana kadar “Yakında” yazısını gösterir. Demo onu göstermeye devam eder.',
      },
    ],
  },
  {
    version: '5.28.0',
    date: '2026-11-20',
    items: [
      {
        en: 'An event’s payments are grouped by day, and an expense stands together with the payment that paid it back. “Find more” is now an offer above the list, apart from “Add”.',
        nl: 'De betalingen van een gebeurtenis staan per dag, en een uitgave staat samen met de betaling waarmee ze is terugbetaald. “Meer zoeken” is nu een aanbod boven de lijst, los van “Toevoegen”.',
        tr: 'Bir etkinliğin ödemeleri güne göre gruplanıyor ve bir harcama, onu geri ödeyen ödemeyle birlikte duruyor. “Daha fazla bul” artık listenin üstünde, “Ekle”den ayrı bir öneri.',
      },
      {
        en: 'Renaming a transaction offers the new name only to transactions that do not carry it yet, and the offer no longer follows you to another transaction. Every Amazon and bol.com payment now counts as the same shop, whatever its order code.',
        nl: 'Een transactie hernoemen biedt de nieuwe naam alleen aan voor transacties die hem nog niet hebben, en het aanbod gaat niet meer mee naar een andere transactie. Elke betaling aan Amazon en bol.com telt nu als dezelfde winkel, wat de bestelcode ook is.',
        tr: 'Bir işlemi yeniden adlandırmak, yeni adı yalnızca henüz o adı taşımayan işlemlere önerir ve öneri artık başka bir işleme geçince peşinden gelmez. Her Amazon ve bol.com ödemesi, sipariş kodu ne olursa olsun artık aynı mağaza sayılır.',
      },
      {
        en: 'Planning: a subject in the red can be covered from the pool even when nothing is left to give, a funded subject offers “Spent” to go back to what it used, and funding an unplanned row shows “Funded” and “Still needed” apart.',
        nl: 'Plannen: een onderwerp in het rood kan uit de pot worden gedekt, ook als er niets meer te verdelen is; een gevuld onderwerp biedt “Uitgegeven” om terug te gaan naar wat het gebruikte; en bij het vullen van een ongeplande regel staan “Gevuld” en “Nog nodig” apart.',
        tr: 'Planlama: ekside olan bir konu, verilecek para kalmasa bile havuzdan karşılanabilir; karşılanmış bir konu, kullandığı tutara dönmek için “Harcanan” seçeneğini sunar; planlanmamış bir satır karşılanırken “Karşılanan” ve “Kalan ihtiyaç” ayrı gösterilir.',
      },
      {
        en: 'Charts with points you can tap: a dot grows under the pointer, it is easier to hit, and Periods and the recurring year chart show their values at the left. In a desktop window the review’s Skip and Confirm no longer move from card to card.',
        nl: 'Grafieken met punten waarop je kunt tikken: een punt groeit onder de aanwijzer, is makkelijker te raken, en Periodes en de jaargrafiek van Terugkerend tonen links hun waarden. In een desktopvenster verspringen Overslaan en Bevestigen in de controle niet meer per kaart.',
        tr: 'Dokunulabilen noktaları olan grafikler: nokta işaretçinin altında büyür, vurması daha kolaydır; Dönemler ve düzenli ödemelerin yıl grafiği değerlerini solda gösterir. Masaüstü penceresinde incelemedeki Atla ve Onayla düğmeleri artık karttan karta yer değiştirmiyor.',
      },
      {
        en: 'For a Google account the welcome screen now says “Continue with Google”: Google asks which account in any case.',
        nl: 'Voor een Google-account staat op het welkomstscherm nu “Doorgaan met Google”: Google vraagt hoe dan ook welk account.',
        tr: 'Google hesabı için karşılama ekranında artık “Google ile devam et” yazıyor: Google zaten hangi hesap olduğunu soruyor.',
      },
    ],
  },
  {
    version: '5.27.0',
    date: '2026-11-20',
    items: [
      {
        en: 'Home in a desktop window is tidier: every block is a card with its title and “See all” inside, and the two columns are about the same length.',
        nl: 'Het scherm Start is in een desktopvenster overzichtelijker: elk blok is een kaart met zijn titel en “Alles zien” erin, en de twee kolommen zijn ongeveer even lang.',
        tr: 'Ana sayfa masaüstü penceresinde daha düzenli: her blok, başlığı ve “Tümünü gör” bağlantısı içinde olan bir kart; iki sütun da yaklaşık aynı uzunlukta.',
      },
      {
        en: '“This space’s accounts” shows each account’s balance. An account whose bank states no balance shows a dash, and a loan that ING only offered you is no longer listed as an account.',
        nl: '“Rekeningen van deze space” toont het saldo van elke rekening. Een rekening waarvoor de bank geen saldo opgeeft toont een streepje, en een lening die ING je alleen heeft aangeboden staat niet meer als rekening in de lijst.',
        tr: '“Bu alanın hesapları” her hesabın bakiyesini gösteriyor. Bankanın bakiye bildirmediği bir hesap çizgi gösterir; ING’nin yalnızca teklif ettiği bir kredi de artık hesap olarak listelenmiyor.',
      },
      {
        en: 'Savings accounts read the right way round: money leaving one is “Taken out”, money arriving is “Set aside”, and transactions filed the wrong way are corrected by themselves. A bonus or a gift paid into a savings account can now be filed as income.',
        nl: 'Spaarrekeningen lezen nu de goede kant op: geld dat eraf gaat is “Opgenomen”, geld dat erbij komt is “Opzijgezet”, en transacties die verkeerd om stonden worden vanzelf verbeterd. Een bonus of een cadeau dat op een spaarrekening wordt gestort kun je nu als inkomen boeken.',
        tr: 'Birikim hesapları artık doğru yönden okunuyor: hesaptan çıkan para “Geri çekilen”, hesaba gelen para “Kenara konan”; ters kaydedilmiş işlemler de kendiliğinden düzeltilir. Bir birikim hesabına yatan ikramiye veya hediye artık gelir olarak kaydedilebilir.',
      },
      {
        en: 'In a desktop window a popup grows out of the button you pressed and shrinks back into it.',
        nl: 'In een desktopvenster groeit een pop-up uit de knop waarop je drukte en krimpt hij daar weer in terug.',
        tr: 'Masaüstü penceresinde bir açılır pencere, bastığın düğmeden büyüyerek açılır ve kapanırken yine oraya küçülür.',
      },
      {
        en: 'The munni app icon can follow your phone’s theme: themed icons on Android 13 and later, dark and tinted icons on iOS 18 and later.',
        nl: 'Het pictogram van de munni-app kan het thema van je telefoon volgen: themapictogrammen op Android 13 en later, donkere en getinte pictogrammen op iOS 18 en later.',
        tr: 'munni uygulama simgesi telefonunun temasına uyabilir: Android 13 ve sonrasında temalı simgeler, iOS 18 ve sonrasında koyu ve renk tonlu simgeler.',
      },
    ],
  },
  {
    version: '5.26.0',
    date: '2026-11-19',
    items: [
      {
        en: 'Groceries is now a category of its own, with sub-categories such as Bread & Grains, Fruit and Household & Cleaning. Consumption is now called Eating out. Your payments keep their place, and a Groceries category you made yourself is folded into the new one.',
        nl: 'Boodschappen is nu een eigen categorie, met subcategorieën zoals Brood & Granen, Fruit en Huishouden & Schoonmaak. Consumptie heet nu Horeca. Je betalingen houden hun plek, en een categorie Boodschappen die je zelf had gemaakt gaat op in de nieuwe.',
        tr: 'Market artık kendi başına bir kategori; Ekmek & Tahıllar, Meyve ve Ev & Temizlik gibi alt kategorileri var. Tüketim’in adı artık Dışarıda yeme içme. Ödemelerin yerinde kalır; kendi oluşturduğun bir Market kategorisi yenisiyle birleştirilir.',
      },
      {
        en: 'The categories screen is easier to read: every main category is a card that says how many sub-categories it holds, and they open inside it.',
        nl: 'Het categorieënscherm leest makkelijker: elke hoofdcategorie is een kaart die zegt hoeveel subcategorieën erin zitten, en ze klappen daarbinnen open.',
        tr: 'Kategoriler ekranı daha kolay okunuyor: her ana kategori, kaç alt kategorisi olduğunu söyleyen bir kart; alt kategoriler kartın içinde açılır.',
      },
      {
        en: 'A receipt is put on a payment for you only when the amount is the same to the cent and the payment is from the receipt’s shop. A receipt that only costs about the same is still offered when you pick one yourself.',
        nl: 'Een bon wordt alleen voor je aan een betaling gehangen als het bedrag tot op de cent gelijk is en de betaling van de winkel van de bon komt. Een bon die alleen ongeveer evenveel kost wordt nog wel aangeboden als je er zelf een kiest.',
        tr: 'Bir fiş, yalnızca tutar kuruşu kuruşuna aynıysa ve ödeme fişin mağazasından geliyorsa senin için bir ödemeye eklenir. Yalnızca yaklaşık aynı tutardaki bir fiş, kendin seçerken yine sunulur.',
      },
      {
        en: 'Money coming in is never labelled as a recurring cost. A refund from your internet provider used to get the subscription’s label and category.',
        nl: 'Geld dat binnenkomt krijgt nooit het label van een vaste last. Een terugbetaling van je internetprovider kreeg eerder het label en de categorie van het abonnement.',
        tr: 'Gelen para asla düzenli gider olarak etiketlenmez. İnternet sağlayıcından gelen bir iade, daha önce aboneliğin etiketini ve kategorisini alıyordu.',
      },
      {
        en: 'When your sign-in has ended, munni now says so and asks you to sign in again, instead of quietly not syncing. And the Reload button on “Update munni to continue” now opens the new version.',
        nl: 'Als je aanmelding is verlopen, zegt munni dat nu en vraagt het je opnieuw in te loggen, in plaats van stilletjes niet te synchroniseren. En de knop Herladen op “Werk munni bij om verder te gaan” opent nu de nieuwe versie.',
        tr: 'Oturumun sona erdiğinde munni artık bunu söylüyor ve yeniden giriş yapmanı istiyor; sessizce eşitlemeyi bırakmıyor. “Devam etmek için munni’yi güncelle” ekranındaki Yeniden yükle düğmesi de artık yeni sürümü açıyor.',
      },
    ],
  },
  {
    version: '5.25.0',
    date: '2026-11-18',
    items: [
      {
        en: 'bol.com receipts are fetched again. bol had changed its site: a sign-in went through and nothing came in after it.',
        nl: 'Bonnen van bol.com worden weer opgehaald. bol had zijn site veranderd: inloggen lukte en daarna kwam er niets binnen.',
        tr: 'bol.com fişleri yeniden alınıyor. bol sitesini değiştirmişti: giriş yapılıyor ama ardından hiçbir şey gelmiyordu.',
      },
      {
        en: 'A sync that fails no longer looks fine. The connection’s card says that the last attempt failed and why, and the bell on Home tells you too; the row leaves by itself once a sync works again.',
        nl: 'Een synchronisatie die mislukt ziet er niet langer goed uit. De kaart van de koppeling zegt dat de laatste poging mislukte en waarom, en de bel op Start meldt het ook; de melding verdwijnt vanzelf zodra een synchronisatie weer lukt.',
        tr: 'Başarısız olan bir eşitleme artık sorunsuz görünmüyor. Bağlantının kartı son denemenin başarısız olduğunu ve nedenini söyler, Ana sayfadaki zil de haber verir; bir eşitleme yeniden çalıştığında satır kendiliğinden kaybolur.',
      },
      {
        en: 'Signing in to ING could stay on “Signing in…” after you had approved it in the ING app and pressed the card in munni. It now finishes.',
        nl: 'Inloggen bij ING kon op “Bezig met inloggen…” blijven staan nadat je het in de ING-app had goedgekeurd en op de kaart in munni had gedrukt. Het wordt nu afgerond.',
        tr: 'ING’ye giriş, ING uygulamasında onay verip munni’deki karta bastıktan sonra “Giriş yapılıyor…” ekranında kalabiliyordu. Artık tamamlanıyor.',
      },
    ],
  },
  {
    version: '5.23.2',
    date: '2026-11-17',
    items: [
      {
        en: 'Android: the app could close by itself on an account with many store receipts. Receipts carry their invoices and photos, and the phone was handed all of them at once; they now arrive in smaller parts.',
        nl: 'Android: de app kon vanzelf afsluiten bij een account met veel winkelbonnen. Bonnen dragen hun facturen en foto’s mee, en de telefoon kreeg ze allemaal tegelijk aangereikt; ze komen nu in kleinere delen binnen.',
        tr: 'Android: çok sayıda mağaza fişi olan bir hesapta uygulama kendiliğinden kapanabiliyordu. Fişler faturalarını ve fotoğraflarını da taşır ve telefona hepsi birden veriliyordu; artık daha küçük parçalar halinde geliyor.',
      },
      {
        en: 'Receipts are lighter: a photo or an invoice is read when you open the receipt, not every time the app goes through your receipts. They are still on every device, offline too. This version cannot sync with older ones, so update the app on all your devices.',
        nl: 'Bonnen zijn lichter: een foto of factuur wordt gelezen wanneer je de bon opent, niet elke keer dat de app je bonnen doorloopt. Ze staan nog steeds op elk apparaat, ook offline. Deze versie kan niet synchroniseren met oudere versies: werk de app op al je apparaten bij.',
        tr: 'Fişler daha hafif: bir fotoğraf veya fatura, uygulama fişlerini her taradığında değil, fişi açtığında okunur. Hâlâ her cihazda, çevrimdışıyken de duruyorlar. Bu sürüm eski sürümlerle eşitlenemez; uygulamayı tüm cihazlarında güncelle.',
      },
    ],
  },
  {
    version: '5.23.0',
    date: '2026-11-17',
    items: [
      {
        en: 'The bell has two parts: General (friend requests, invitations, what is new) and the space you are in. A notification that is no longer true leaves by itself, on your phone too: a plan that is covered again, transactions you reviewed, a request you answered.',
        nl: 'De bel heeft twee delen: Algemeen (vriendschapsverzoeken, uitnodigingen, wat er nieuw is) en de space waarin je bent. Een melding die niet meer klopt verdwijnt vanzelf, ook op je telefoon: een plan dat weer gedekt is, transacties die je hebt beoordeeld, een verzoek dat je hebt beantwoord.',
        tr: 'Zilin iki bölümü var: Genel (arkadaşlık istekleri, davetler, yenilikler) ve içinde bulunduğun alan. Artık geçerli olmayan bir bildirim kendiliğinden kaybolur, telefonunda da: yeniden karşılanan bir plan, incelediğin işlemler, yanıtladığın bir istek.',
      },
      {
        en: 'Safe to spend has its own screen: what is in your accounts, what is still due and what you set aside, in one picture.',
        nl: 'Vrij te besteden heeft een eigen scherm: wat er op je rekeningen staat, wat er nog af moet en wat je opzij hebt gezet, in één beeld.',
        tr: 'Harcanabilir tutarın kendi ekranı var: hesaplarında ne olduğu, daha neyin ödeneceği ve neyi kenara ayırdığın tek bir görünümde.',
      },
      {
        en: 'While adding a transaction you can link what it reimburses right away: pick the transactions, come back to the form, and the link is saved together with it.',
        nl: 'Tijdens het toevoegen van een transactie kun je meteen koppelen wat ze terugbetaalt: kies de transacties, ga terug naar het formulier, en de koppeling wordt samen met de transactie opgeslagen.',
        tr: 'Bir işlem eklerken neyin geri ödemesi olduğunu hemen bağlayabilirsin: işlemleri seç, forma dön, bağlantı işlemle birlikte kaydedilir.',
      },
      {
        en: 'Planning: "Back to the pool" empties a subject in one tap, and the history says which subject changed and by how much.',
        nl: 'Planning: "Terug naar de pot" maakt een onderwerp in één tik leeg, en de geschiedenis zegt welk onderwerp is gewijzigd en met hoeveel.',
        tr: 'Planlama: "Havuza geri al" bir konuyu tek dokunuşla boşaltır ve geçmiş, hangi konunun ne kadar değiştiğini söyler.',
      },
      {
        en: 'A space you delete is erased from the server at once, with everything in it. Deleting a space cannot be undone.',
        nl: 'Een space die je verwijdert wordt meteen van de server gewist, met alles wat erin staat. Een space verwijderen kan niet ongedaan worden gemaakt.',
        tr: 'Sildiğin bir alan, içindeki her şeyle birlikte sunucudan hemen silinir. Bir alanı silmek geri alınamaz.',
      },
      {
        en: 'Smaller things: category suggestions from another space can be turned down ("Not interested"); a balance correction to 0 works; the budget chart\'s label is readable again on the iPhone; on a computer, Settings sits right under the list in the side panel; and a shop that wants a check in its own window is no longer described as an approval in an app.',
        nl: 'Kleinere dingen: categorievoorstellen uit een andere space kun je afslaan ("Niet nodig"); een saldocorrectie naar 0 werkt; het label van de budgetgrafiek is op de iPhone weer leesbaar; op een computer staat Instellingen direct onder de lijst in het zijpaneel; en een winkel die een controle in haar eigen venster wil, wordt niet meer beschreven als een goedkeuring in een app.',
        tr: 'Küçük şeyler: başka bir alandan gelen kategori önerilerini geri çevirebilirsin ("İlgilenmiyorum"); bakiyeyi 0\'a düzeltmek çalışır; bütçe grafiğinin etiketi iPhone\'da yeniden okunur; bilgisayarda Ayarlar yan panelde listenin hemen altında durur; ve kendi penceresinde bir kontrol isteyen mağaza artık bir uygulamadaki onay gibi anlatılmaz.',
      },
    ],
  },
  {
    version: '5.22.0',
    date: '2026-11-16',
    items: [
      {
        en: 'New transactions, told once: after the nightly bank update each space says how many transactions are new in that space. A space that got nothing stays quiet, and a deleted space no longer sends its untitled notification.',
        nl: 'Nieuwe transacties, één keer gemeld: na de nachtelijke bankupdate zegt elke space hoeveel transacties er in die space nieuw zijn. Een space die niets kreeg blijft stil, en een verwijderde space stuurt zijn melding zonder naam niet meer.',
        tr: 'Yeni işlemler bir kez bildirilir: gece yapılan banka güncellemesinden sonra her alan, o alanda kaç işlemin yeni olduğunu söyler. Hiçbir şey almayan alan sessiz kalır ve silinmiş bir alan artık adsız bildirimini göndermez.',
      },
      {
        en: 'Amounts and percentages take the comma of your phone\'s keypad: 7,5 and 7.5 both mean seven and a half, in every field.',
        nl: 'Bedragen en percentages nemen de komma van het toetsenbord van je telefoon: 7,5 en 7.5 betekenen allebei zeven en een half, in elk veld.',
        tr: 'Tutarlar ve yüzdeler telefonunun tuş takımındaki virgülü kabul eder: 7,5 ve 7.5 her alanda yedi buçuk anlamına gelir.',
      },
      {
        en: 'Signing in on a new device fetches your data as it stands today, not every change ever made to it: the first sign-in takes as long as your data is big, however long you have used the app.',
        nl: 'Aanmelden op een nieuw apparaat haalt je gegevens op zoals ze nu zijn, niet elke wijziging die er ooit in is gemaakt: de eerste aanmelding duurt zo lang als je gegevens groot zijn, hoe lang je de app ook gebruikt.',
        tr: 'Yeni bir cihazda oturum açmak verilerini bugünkü haliyle getirir, şimdiye kadar yapılmış her değişikliği değil: ilk oturum açma, uygulamayı ne kadar süredir kullanırsan kullan, verilerinin büyüklüğü kadar sürer.',
      },
      {
        en: 'Android: if the app stops by itself, its next start reports why, so a crash no longer goes unseen. The app also gets more memory to work with on the phone.',
        nl: 'Android: als de app uit zichzelf stopt, meldt de volgende start waarom, zodat een crash niet meer ongezien blijft. De app krijgt op de telefoon ook meer geheugen om mee te werken.',
        tr: 'Android: uygulama kendiliğinden kapanırsa bir sonraki açılış nedenini bildirir; böylece bir çökme artık fark edilmeden kalmaz. Uygulama telefonda çalışmak için daha fazla bellek de alır.',
      },
    ],
  },
  {
    version: '5.21.3',
    date: '2026-11-15',
    items: [
      {
        en: 'Signing in on a new phone: your data arrives many times faster, and while it comes in the waiting screen counts what it has fetched instead of standing still.',
        nl: 'Aanmelden op een nieuwe telefoon: je gegevens komen vele malen sneller binnen, en terwijl ze binnenkomen telt het wachtscherm wat het heeft opgehaald in plaats van stil te staan.',
        tr: 'Yeni bir telefonda oturum açma: verilerin çok daha hızlı geliyor ve gelirken bekleme ekranı yerinde durmak yerine getirdiklerini sayıyor.',
      },
    ],
  },
  {
    version: '5.21.2',
    date: '2026-11-12',
    items: [
      {
        en: 'Behind the scenes: the server no longer restarts itself when its hourly bank and shop update runs into a slow connection, and it answers the question the app asks at every start faster.',
        nl: 'Achter de schermen: de server start niet meer opnieuw op wanneer de bank- en winkelupdate van elk uur op een trage verbinding stuit, en beantwoordt de vraag die de app bij elke start stelt sneller.',
        tr: 'Perde arkasında: saatlik banka ve mağaza güncellemesi yavaş bir bağlantıya takıldığında sunucu artık kendini yeniden başlatmıyor ve uygulamanın her açılışta sorduğu soruyu daha hızlı yanıtlıyor.',
      },
    ],
  },
  {
    version: '5.21.1',
    date: '2026-11-12',
    items: [
      {
        en: 'Behind the scenes: the service that collects crash reports was updated by its maker and one of its parts kept restarting on the server. It runs as one part now; nothing changes in the app.',
        nl: 'Achter de schermen: de dienst die crashrapporten verzamelt is door de maker bijgewerkt, waarna een onderdeel ervan op de server steeds opnieuw startte. Hij draait nu als één onderdeel; in de app verandert niets.',
        tr: 'Perde arkasında: çökme raporlarını toplayan hizmet üreticisi tarafından güncellendi ve bir parçası sunucuda sürekli yeniden başlıyordu. Artık tek parça olarak çalışıyor; uygulamada hiçbir şey değişmiyor.',
      },
    ],
  },
  {
    version: '5.21.0',
    date: '2026-11-12',
    items: [
      {
        en: 'Splits are rebuilt: a split has a picture, days and a currency; owners invite with a link (a QR code, a limit on people or days, or their approval first) or ask a friend; an expense is divided equally, by amounts or by percentages — in another currency too, with a photo of the receipt — and can be one of your own transactions from any space. Settling works out the fewest payments, tells everyone their amount, and archives the split when all are marked paid. Link a split to your events to see what the whole thing cost.',
        nl: 'Splits zijn herbouwd: een split heeft een foto, dagen en een valuta; eigenaren nodigen uit met een link (een QR-code, een limiet op mensen of dagen, of eerst hun goedkeuring) of vragen een vriend; een uitgave verdeel je gelijk, in bedragen of in percentages — ook in een andere valuta, met een foto van de bon — en kan een van je eigen transacties uit elke space zijn. Afrekenen berekent de minste betalingen, vertelt iedereen zijn bedrag en archiveert de split zodra alles als betaald is gemarkeerd. Koppel een split aan je evenementen om te zien wat het geheel heeft gekost.',
        tr: 'Bölüşmeler yeniden kuruldu: bir bölüşmenin fotoğrafı, günleri ve para birimi var; sahipler bir bağlantıyla (QR kodu, kişi ya da gün sınırı ya da önce kendi onayları) davet eder ya da bir arkadaşa sorar; bir harcama eşit, tutarlara ya da yüzdelere göre bölüştürülür — başka bir para biriminde de, fiş fotoğrafıyla — ve herhangi bir alanınızdaki kendi işlemlerinizden biri olabilir. Hesaplaşma en az sayıda ödemeyi bulur, herkese tutarını bildirir ve hepsi ödendi olarak işaretlenince bölüşmeyi arşivler. Tamamının neye mal olduğunu görmek için bir bölüşmeyi etkinliklerinize bağlayın.',
      },
      {
        en: 'Receipts: categorise a payment by the lines of its receipt — tick lines, pick a category, and munni keeps count of what is left; a receipt that says exactly the payment’s amount is filed by itself from what you chose before. Keep a receipt from Home before its transaction exists and munni proposes it when the payment arrives. Discounts on single lines of shop receipts are kept. Where your munni has it switched on, a photo is read into lines by AI — it asks you first.',
        nl: 'Bonnen: categoriseer een betaling per regel van de bon — vink regels aan, kies een categorie en munni houdt bij wat er over is; een bon met precies het bedrag van de betaling wordt vanzelf ingedeeld op basis van wat je eerder koos. Bewaar een bon vanaf Start nog voordat de transactie er is en munni stelt hem voor zodra de betaling binnenkomt. Kortingen op losse regels van winkelbonnen blijven bewaard. Waar jouw munni het aan heeft staan, leest AI een foto uit tot regels — het vraagt het je eerst.',
        tr: 'Fişler: bir ödemeyi fişinin satırlarına göre kategorileyin — satırları işaretleyin, bir kategori seçin, munni kalanı takip eder; tutarı ödemeyle birebir aynı olan fiş, daha önce seçtiklerinize göre kendiliğinden kategorilenir. İşlemi henüz yokken Ana sayfadan bir fiş saklayın; ödeme geldiğinde munni onu önerir. Mağaza fişlerinde tek tek satırlardaki indirimler korunur. munni’nizde açıksa bir fotoğraf yapay zekâyla satırlara dönüştürülür — önce size sorar.',
      },
      {
        en: 'Bank accounts: type a transaction on a bank account for what the bank has not shown yet. It counts in that account’s balance in this space, and when the bank’s own transaction arrives munni links the two, so it counts once.',
        nl: 'Bankrekeningen: typ een transactie op een bankrekening voor wat de bank nog niet heeft getoond. Hij telt mee in het saldo van die rekening in deze space, en zodra de eigen transactie van de bank binnenkomt koppelt munni de twee, zodat hij één keer telt.',
        tr: 'Banka hesapları: bankanın henüz göstermediği bir harcama için banka hesabına bir işlem yazın. Bu alanda o hesabın bakiyesine sayılır ve bankanın kendi işlemi geldiğinde munni ikisini birbirine bağlar; böylece bir kez sayılır.',
      },
      {
        en: 'Planning, goals and budgets: what a planned row did not use rolls over as funding for the next period; a goal can be cashed out at any time and names what it bought; a budget’s carry-over has a maximum.',
        nl: 'Plannen, doelen en budgetten: wat een geplande rij niet gebruikte, schuift door als geld voor de volgende periode; een doel kun je op elk moment verzilveren en het zegt wat ervan gekocht is; het doorschuiven van een budget heeft een maximum.',
        tr: 'Planlama, hedefler ve bütçeler: planlanan bir satırın kullanmadığı tutar bir sonraki döneme kaynak olarak devreder; bir hedef istediğiniz zaman nakde çevrilebilir ve neyin alındığını söyler; bir bütçenin devri için üst sınır var.',
      },
      {
        en: 'Pictures and looks: search the web for a picture wherever you can add one (where switched on); see-through pictures keep their transparency; the colours you pick stay readable in dark mode.',
        nl: 'Afbeeldingen en uiterlijk: zoek op het web naar een afbeelding overal waar je er een kunt toevoegen (waar het aan staat); doorzichtige afbeeldingen blijven doorzichtig; de kleuren die je kiest blijven leesbaar in de donkere modus.',
        tr: 'Resimler ve görünüm: resim ekleyebildiğiniz her yerde web’de resim arayın (açık olduğu yerde); saydam resimler saydamlığını korur; seçtiğiniz renkler koyu modda okunaklı kalır.',
      },
      {
        en: 'Sturdier: going offline finishes or changes nothing; the first start on a phone no longer waits forever and says which step it is on; an invitation link survives the sign-in; an export can cover several spaces; notifications recover on a device the server lost.',
        nl: 'Steviger: offline gaan maakt het af of verandert niets; de eerste start op een telefoon wacht niet meer eindeloos en zegt bij welke stap hij is; een uitnodigingslink overleeft het inloggen; een export kan meerdere spaces bevatten; meldingen herstellen zich op een toestel dat de server kwijt was.',
        tr: 'Daha sağlam: çevrimdışına geçiş ya tamamlanır ya da hiçbir şeyi değiştirmez; telefonda ilk açılış artık sonsuza dek beklemez ve hangi adımda olduğunu söyler; davet bağlantısı oturum açmadan sonra da çalışır; dışa aktarma birden fazla alanı kapsayabilir; sunucunun kaybettiği cihazda bildirimler kendini toparlar.',
      },
    ],
  },
  {
    version: '5.20.0',
    date: '2026-11-08',
    items: [
      {
        en: 'Review: everything munni works out about a transaction — category, counterparty, loan, event, recurring cost and receipt — is prepared the moment it lands on your device, so the card opens complete and nothing pops in; rows that do not apply are dimmed instead of hidden. A debt payment needs its loan before Confirm, counterparty lists show what each account is regularly paid, money back from savings is suggested as a withdrawal, Albert Heijn card lines bulk-update together, and a search icon looks a vague title up on the web.',
        nl: 'Beoordelen: alles wat munni over een transactie uitzoekt — categorie, tegenrekening, lening, evenement, vaste last en bon — staat klaar zodra die op je toestel binnenkomt, dus de kaart opent compleet en er springt niets meer in beeld; rijen die niet van toepassing zijn worden gedimd in plaats van verborgen. Een aflossing heeft haar lening nodig voor Bevestigen, tegenrekeningen tonen wat er regelmatig naartoe gaat, geld terug van sparen wordt voorgesteld als opname, Albert Heijn-pinregels worden samen bijgewerkt en een zoekicoon zoekt een vage omschrijving op het web op.',
        tr: 'İnceleme: munni’nin bir işlem hakkında çıkardığı her şey — kategori, karşı hesap, kredi, etkinlik, düzenli gider ve fiş — işlem cihazınıza ulaştığı anda hazırlanır; kart eksiksiz açılır ve sonradan hiçbir şey belirmez, geçerli olmayan satırlar gizlenmek yerine soluklaşır. Bir kredi ödemesi Onayla’dan önce kredisini ister, karşı hesap listeleri her hesaba düzenli ödenen tutarı gösterir, birikimden dönen para çekim olarak önerilir, Albert Heijn kart satırları birlikte güncellenir ve bir arama simgesi belirsiz bir açıklamayı web’de arar.',
      },
      {
        en: 'Transactions: the tab holds your whole history, a page at a time; adding a transaction is its own screen with every field (event, note, reimbursement, recurring cost); a reserved payment hands what you set on it to the booked one and no longer stays behind as a duplicate; link pickers jump to the right date; events take many transactions at once, archived events are labelled with a peek, and every account shows the name your space gave it.',
        nl: 'Transacties: het tabblad bevat je hele geschiedenis, een pagina tegelijk; een transactie toevoegen is een eigen scherm met elk veld (evenement, notitie, terugbetaling, vaste last); een gereserveerde betaling geeft wat je erop zette door aan de geboekte en blijft niet meer als dubbele staan; koppelkiezers springen naar de juiste datum; evenementen nemen veel transacties tegelijk, gearchiveerde evenementen krijgen een label en een voorvertoning, en elke rekening toont de naam die je space haar gaf.',
        tr: 'İşlemler: sekme tüm geçmişinizi sayfa sayfa tutar; işlem eklemek her alanı (etkinlik, not, geri ödeme, düzenli gider) olan kendi ekranıdır; rezerve bir ödeme üzerine koyduklarınızı kesinleşen işleme devreder ve artık kopya olarak kalmaz; bağlama seçicileri doğru tarihe atlar; etkinliklere tek seferde çok işlem eklenir, arşivlenen etkinlikler etiket ve önizleme alır ve her hesap, alanınızın ona verdiği adı gösterir.',
      },
      {
        en: 'Banks and accounts: banks are connected and managed under All accounts (Connections is now Connected services, for shops and registries), through a picker that goes straight into Enable Banking, GoCardless or munni’s own connector. Consents last the bank’s full term (up to 180 days), PayPal keeps one account across reconnects, Reconnect only shows when a connection really needs you and takes you there, a sync button on Home lists the connections you sync by hand, ING keeps your login on your device, DUO shows as the loan it is, ASN works again, older history is fetched by itself, and the "too many requests" errors are gone. Accounts are grouped by type, archived ones fold away, and new spaces start with just the cash wallet.',
        nl: 'Banken en rekeningen: banken koppel en beheer je onder Alle rekeningen (Koppelingen heet nu Gekoppelde diensten, voor winkels en registers), via een kiezer die direct naar Enable Banking, GoCardless of munni’s eigen connector gaat. Toestemmingen duren de volle termijn van de bank (tot 180 dagen), PayPal houdt één rekening bij opnieuw koppelen, Opnieuw koppelen verschijnt alleen als een koppeling je echt nodig heeft en brengt je erheen, een synchroniseerknop op Start toont de koppelingen die je zelf synchroniseert, ING bewaart je login op je toestel, DUO staat er als de lening die het is, ASN werkt weer, oudere geschiedenis wordt vanzelf opgehaald en de "te veel verzoeken"-fouten zijn weg. Rekeningen zijn per type gegroepeerd, gearchiveerde klappen weg en nieuwe spaces beginnen met alleen de contantportemonnee.',
        tr: 'Bankalar ve hesaplar: bankalar Tüm hesaplar altında bağlanır ve yönetilir (Bağlantılar artık mağazalar ve kayıt kurumları için Bağlı hizmetler), doğrudan Enable Banking’e, GoCardless’a ya da munni’nin kendi bağlayıcısına giden bir seçiciyle. İzinler bankanın tam süresi kadar geçerli (180 güne kadar), PayPal yeniden bağlanınca tek hesabını korur, Yeniden bağlan yalnızca bir bağlantı gerçekten sizi gerektirdiğinde görünür ve sizi oraya götürür, Ana sayfadaki bir eşitleme düğmesi elle eşitlediğiniz bağlantıları listeler, ING girişinizi cihazınızda saklar, DUO olduğu gibi bir kredi olarak görünür, ASN yeniden çalışır, eski geçmiş kendiliğinden alınır ve "çok fazla istek" hataları kalktı. Hesaplar türe göre gruplanır, arşivlenenler katlanır ve yeni alanlar yalnızca nakit cüzdanla başlar.',
      },
      {
        en: 'Planning: events get their own segment, an unplanned row can be funded for this period only, overlapping categories are settled where they show, the colours say funded / short / overspent at a glance, a credit card can join the pool, a new period continues your plan, and the subjects in the red get a review sheet that walks them one by one.',
        nl: 'Plannen: evenementen krijgen hun eigen segment, een ongeplande rij kan alleen voor deze periode geld krijgen, overlappende categorieën los je op waar ze verschijnen, de kleuren zeggen in één oogopslag gevuld / tekort / overschreden, een creditcard kan in de pot, een nieuwe periode zet je plan voort en de onderwerpen in het rood krijgen een overzicht dat ze één voor één langsloopt.',
        tr: 'Planlama: etkinliklerin kendi bölümü var, planlanmamış bir satıra yalnızca bu dönem için para ayrılabilir, çakışan kategoriler göründükleri yerde çözülür, renkler bir bakışta dolu / eksik / aşılmış der, bir kredi kartı havuza katılabilir, yeni dönem planınızı sürdürür ve kırmızıdaki konular onları tek tek dolaşan bir inceleme sayfası alır.',
      },
      {
        en: 'Receipts: zoom into a receipt’s picture or its PDF to read single items (the PDF opens on desktop again); the receipt sheet starts with the search, suggests at most three, takes a photo or an upload on the phone too, and lets you peek at a receipt before attaching it; a bulk update now walks the receipts one by one, like the counter transactions.',
        nl: 'Bonnen: zoom in op de foto of de pdf van een bon om losse artikelen te lezen (de pdf opent weer op de computer); het bonnenpaneel begint met zoeken, stelt er hooguit drie voor, neemt ook op de telefoon een foto of upload aan en laat je een bon eerst bekijken voor je hem koppelt; een bulkwijziging loopt de bonnen nu één voor één langs, zoals de tegentransacties.',
        tr: 'Fişler: tek tek ürünleri okumak için bir fişin fotoğrafına ya da PDF’ine yakınlaşın (PDF bilgisayarda yeniden açılıyor); fiş sayfası aramayla başlar, en fazla üç öneri sunar, telefonda da fotoğraf ya da yükleme alır ve bağlamadan önce fişe göz atmanızı sağlar; toplu güncelleme artık karşı işlemler gibi fişleri de tek tek dolaşır.',
      },
      {
        en: 'Charts, debts and budgets: the selection dot glides along the line, the balance turns red below zero, "vs last period" reads any day, graphs can be limited to the accounts you pick, cards resize smoothly. The payoff planner draws every line to its end, finds the extra a target date needs and keeps its cards steady while you drag. Budgets use icons only, start with the name, label their budget line and explain why Warn me is off.',
        nl: 'Grafieken, schulden en budgetten: de selectiepunt glijdt over de lijn, het saldo kleurt rood onder nul, "vs vorige periode" leest elke dag af, grafieken kunnen beperkt worden tot de rekeningen die je kiest en kaarten passen soepel van grootte aan. De aflosplanner tekent elke lijn tot het eind, berekent de extra aflossing voor een streefdatum en houdt zijn kaarten stil terwijl je schuift. Budgetten gebruiken alleen iconen, beginnen met de naam, labelen hun budgetlijn en leggen uit waarom Waarschuw me uit staat.',
        tr: 'Grafikler, borçlar ve bütçeler: seçim noktası çizgi üzerinde kayar, bakiye sıfırın altında kırmızıya döner, "önceki döneme göre" her günü okur, grafikler seçtiğiniz hesaplarla sınırlanabilir, kartlar yumuşakça boyut değiştirir. Ödeme planlayıcı her çizgiyi sonuna kadar çizer, hedef tarih için gereken ek ödemeyi bulur ve kaydırırken kartlarını sabit tutar. Bütçeler yalnızca simge kullanır, adla başlar, bütçe çizgisini etiketler ve Uyarı eşiği’nin neden kapalı olduğunu açıklar.',
      },
      {
        en: 'Home and navigation: choose the bar at the bottom per space (Home plus up to seven), the side panel on a tablet or computer lists every feature, Safe to spend is rebuilt around the accounts you spend from and what your plan keeps aside, "Hide sensitive figures" masks your balances for a demo, notifications are set per space, name their space and open the right screen, the bell has Clear all, and "Continue as" goes straight to Google or Apple.',
        nl: 'Start en navigatie: kies per space de balk onderin (Start plus tot zeven), het zijpaneel op tablet of computer toont elke functie, Vrij te besteden is herbouwd rond de rekeningen waarmee je betaalt en wat je plan opzijzet, "Gevoelige bedragen verbergen" maskeert je saldi voor een demo, meldingen stel je per space in, noemen hun space en openen het juiste scherm, de bel heeft Alles wissen en "Doorgaan als" gaat direct naar Google of Apple.',
        tr: 'Ana sayfa ve gezinme: alttaki çubuğu alan başına seçin (Ana sayfa artı yediye kadar), tablet ya da bilgisayardaki yan panel her özelliği listeler, Harcanabilir tutar harcama yaptığınız hesaplar ve planınızın ayırdıkları etrafında yeniden kuruldu, "Hassas tutarları gizle" bir demo için bakiyelerinizi maskeler, bildirimler alan başına ayarlanır, alanlarını adlandırır ve doğru ekranı açar, zilde Tümünü temizle var ve "Şu kişi olarak devam et" doğrudan Google’a ya da Apple’a gider.',
      },
      {
        en: 'Insights and goals: tips that give the same advice share one card, and ten new kinds watch for a missing charge, a late salary, a double charge, a bill that went up, creeping or fast spending, your costliest weekday, no-spend streaks and the debts an extra payment would clear. A reached goal can be cashed out: the withdrawals that bought it stop counting against your saving, and what is left goes back to the pool.',
        nl: 'Inzichten en doelen: tips met hetzelfde advies delen één kaart, en tien nieuwe soorten letten op een gemiste afschrijving, een laat salaris, een dubbele afschrijving, een rekening die omhoogging, sluipend of snel uitgeven, je duurste weekdag, dagen zonder uitgaven en de schulden die een extra aflossing wegwerkt. Een bereikt doel kun je verzilveren: de opnames die het kochten tellen niet meer tegen je sparen, en wat overblijft gaat terug naar de pot.',
        tr: 'İçgörüler ve hedefler: aynı tavsiyeyi veren ipuçları tek kartı paylaşır ve on yeni tür eksik bir tahsilatı, geciken maaşı, çift tahsilatı, artan bir faturayı, sinsi ya da hızlı harcamayı, en pahalı hafta gününüzü, harcamasız günleri ve ek bir ödemenin kapatacağı borçları izler. Ulaşılan bir hedef nakde çevrilebilir: onu satın alan çekimler artık birikiminize karşı sayılmaz ve kalan havuza döner.',
      },
      {
        en: 'Shared spaces and speed: in a space where you are a reader everything is visible and nothing can be changed, so your device always shows what the owner sees. The phone apps are much faster with many transactions (the receipt matcher and Confirm no longer redraw every screen), the first load downloads only what the first screen needs, a streamed bank or shop sign-in reacts in a fraction of a second, and the server comes back by itself after the NAS restarts.',
        nl: 'Gedeelde spaces en snelheid: in een space waar je lezer bent is alles zichtbaar en kan niets veranderen, zodat je toestel altijd laat zien wat de eigenaar ziet. De telefoonapps zijn veel sneller bij veel transacties (de bonnenkoppelaar en Bevestigen tekenen niet meer elk scherm opnieuw), de eerste keer laden haalt alleen op wat het eerste scherm nodig heeft, een gestreamde inlog bij bank of winkel reageert binnen een fractie van een seconde en de server komt vanzelf terug als de NAS herstart.',
        tr: 'Paylaşılan alanlar ve hız: okuyucu olduğunuz bir alanda her şey görünür ve hiçbir şey değiştirilemez, böylece cihazınız her zaman sahibin gördüğünü gösterir. Telefon uygulamaları çok işlemle çok daha hızlı (fiş eşleştirici ve Onayla artık her ekranı yeniden çizmiyor), ilk yükleme yalnızca ilk ekranın ihtiyacını indirir, akışlı bir banka ya da mağaza girişi saniyenin bir kesrinde tepki verir ve NAS yeniden başladığında sunucu kendiliğinden geri gelir.',
      },
    ],
  },
  {
    version: '5.19.0',
    date: '2026-10-09',
    items: [
      {
        en: 'Every transaction passes through your review now — a confident guess fills in the category but never ticks the row off; only your own edit on the transaction page does. Rows the guess had ticked off earlier are back in the queue once.',
        nl: 'Elke transactie gaat nu door je controle — een zekere gok vult de categorie in maar vinkt de rij nooit af; alleen je eigen wijziging op de transactiepagina doet dat. Rijen die de gok eerder afvinkte staan één keer opnieuw in de rij.',
        tr: 'Artık her işlem sizin incelemenizden geçiyor — emin bir tahmin kategoriyi doldurur ama satırı asla onaylamaz; yalnızca işlem sayfasındaki kendi düzenlemeniz onaylar. Tahminin daha önce onayladığı satırlar bir kez daha sıraya girdi.',
      },
      {
        en: 'Receipts: a match to check shows the receipt and the transaction as two equal rows — tap either to open it; a card slides away when you answer; in the attach sheet the eye opens the receipt in a sheet over the list, the row stays marked, and your search is still there when you come back. Matching runs after every sync, before you review.',
        nl: 'Bonnen: een te controleren match toont de bon en de transactie als twee gelijke rijen — tik op een van beide om te openen; een kaart schuift weg als je antwoordt; in het koppelpaneel opent het oog de bon in een paneel boven de lijst, de rij blijft gemarkeerd en je zoekopdracht staat er nog als je terugkomt. Het matchen draait na elke sync, vóór je controle.',
        tr: 'Fişler: kontrol edilecek bir eşleşme fişi ve işlemi iki eşit satır olarak gösterir — açmak için birine dokunun; yanıtladığınızda kart kayıp gider; ekleme panelinde göz, fişi listenin üstünde bir panelde açar, satır işaretli kalır ve döndüğünüzde aramanız hâlâ yerindedir. Eşleştirme her eşitlemeden sonra, incelemeden önce çalışır.',
      },
      {
        en: 'Planning: a recurring cost, a loan payment or a goal contribution paid this period without a subject shows under Unplanned as what it is, with Plan it adding it to its segment — the pool no longer changes when you add subjects. A subject added again after Start over begins clean. Recurring costs carry their logos in the plan.',
        nl: 'Plannen: een vaste last, een aflossing of een storting op een doel die deze periode zonder onderwerp is betaald staat onder Ongepland als wat het is, met Plan het om het aan zijn segment toe te voegen — de pot verandert niet meer als je onderwerpen toevoegt. Een onderwerp dat je na Opnieuw beginnen weer toevoegt begint schoon. Vaste lasten dragen hun logo in het plan.',
        tr: 'Planlama: bu dönem konusu olmadan ödenen bir düzenli gider, kredi ödemesi ya da hedef katkısı Planlanmamış altında ne ise o olarak görünür ve Planla onu kendi bölümüne ekler — konu eklediğinizde havuz artık değişmez. Baştan başladıktan sonra yeniden eklenen bir konu temiz başlar. Düzenli giderler planda logolarını taşır.',
      },
      {
        en: 'Payoff planner: numbers beside every chart, each loan on its own (a change on one never moves another), a slider per loan with an Apply button that raises the loan’s payment for real, and a switch that explains why the combined plan ends earlier than the minimums: a loan’s payment moves to the next loan when it ends.',
        nl: 'Aflosplanner: cijfers naast elke grafiek, elke lening op zichzelf (een wijziging aan de ene beweegt nooit een andere), een schuif per lening met een Toepassen-knop die de betaling echt verhoogt, en een schakelaar die uitlegt waarom het gezamenlijke plan eerder eindigt dan de minima: de betaling van een lening gaat naar de volgende als ze afloopt.',
        tr: 'Ödeme planlayıcı: her grafiğin yanında sayılar, her kredi kendi başına (birindeki değişiklik diğerini asla oynatmaz), kredi başına bir kaydırıcı ve ödemeyi gerçekten yükselten bir Uygula düğmesi ve birleşik planın neden asgarilerden önce bittiğini açıklayan bir anahtar: bir kredinin ödemesi bitince sonrakine geçer.',
      },
      {
        en: 'Sign-in and feeds: an account a friend shares no longer claims it is not fetched any more on your device; the admin has a bank-connections overview with disconnect; a friend’s diagnosis reads as tables instead of ids.',
        nl: 'Inloggen en feeds: een rekening die een vriend deelt beweert op jouw toestel niet meer dat ze niet meer wordt opgehaald; de beheerder heeft een overzicht van bankverbindingen met loskoppelen; een diagnose leest als tabellen in plaats van ids.',
        tr: 'Giriş ve akışlar: bir arkadaşın paylaştığı hesap cihazınızda artık alınmıyor demiyor; yöneticinin bağlantı kesme özellikli bir banka bağlantıları görünümü var; bir tanı artık kimlikler yerine tablolar olarak okunuyor.',
      },
      {
        en: 'Under the hood: the app and the server report how long the slow paths take, so a sluggish Confirm is measured instead of guessed; a review confirm no longer waits for anything but its own write.',
        nl: 'Onder de motorkap: de app en de server rapporteren hoe lang de trage paden duren, zodat een stroperige Bevestigen wordt gemeten in plaats van gegist; een bevestiging wacht op niets anders dan haar eigen schrijfactie.',
        tr: 'Kaputun altında: uygulama ve sunucu yavaş yolların ne kadar sürdüğünü bildiriyor, böylece ağır bir Onayla tahmin yerine ölçülüyor; bir inceleme onayı artık kendi yazımından başka hiçbir şeyi beklemiyor.',
      },
    ],
  },
  {
    version: '5.18.0',
    date: '2026-10-08',
    items: [
      {
        en: 'Trends, rebuilt: spending cards with the amount on every bar, your own graphs over any mix of categories, a "vs last period" view that compares today with the same day of the previous periods, a breakdown by sub-category, and the transactions behind every chart. The periods follow your space’s period dates. Cash flow is a filled balance line with the expected path to the end of the period and a range view of each period’s high and low — drag over any chart to read a value. Trends has a block on Home.',
        nl: 'Trends, opnieuw gebouwd: uitgavenkaarten met het bedrag op elke balk, je eigen grafieken over elke mix van categorieën, een "t.o.v. vorige periode"-weergave die vandaag vergelijkt met dezelfde dag van vorige periodes, een uitsplitsing per subcategorie en de transacties achter elke grafiek. De periodes volgen de periodedata van je space. Cashflow is een gevulde saldolijn met het verwachte pad tot het einde van de periode en een bereikweergave van het hoogste en laagste punt per periode — sleep over een grafiek om een waarde te lezen. Trends heeft een blok op Start.',
        tr: 'Trendler yeniden kuruldu: her çubukta tutarıyla harcama kartları, istediğiniz kategori karışımı üzerinde kendi grafikleriniz, bugünü önceki dönemlerin aynı günüyle karşılaştıran "önceki döneme göre" görünümü, alt kategoriye göre dağılım ve her grafiğin arkasındaki işlemler. Dönemler alanınızın dönem tarihlerini izler. Nakit akışı, dönem sonuna kadar beklenen yolu gösteren dolgulu bir bakiye çizgisi ve her dönemin en yüksek ve en düşük noktasını gösteren bir aralık görünümüdür — bir değeri okumak için grafiğin üzerinde sürükleyin. Trendlerin Ana sayfada bir bloğu var.',
      },
      {
        en: 'Payoff planner: a chart per debt beside the total, an extra per month for one specific debt (its chart and the total move together), a horizon that fits your plan instead of the thirty-year minimums line, readable year labels, and a Debts entry that reads as a tool rather than another loan.',
        nl: 'Aflosplanner: een grafiek per schuld naast het totaal, een extra per maand voor één specifieke schuld (haar grafiek en het totaal bewegen samen), een horizon die bij je plan past in plaats van de dertigjarige minimumlijn, leesbare jaarlabels en een ingang op Schulden die leest als gereedschap in plaats van als nog een lening.',
        tr: 'Ödeme planlayıcı: toplamın yanında borç başına bir grafik, belirli bir borç için aylık ek (grafiği ve toplam birlikte hareket eder), otuz yıllık asgari çizgisi yerine planınıza uyan bir ufuk, okunabilir yıl etiketleri ve başka bir kredi gibi değil bir araç gibi okunan bir Borçlar girişi.',
      },
      {
        en: 'Planning: the pool now counts what the period already spent — a plan made mid-period shows your balance plus what went out, and you decide which already-paid subjects to fund. Nothing is funded by itself any more. The unplanned sheet just plans; the suggestion amounts say they can be tapped; "Start over" in the menu removes every subject and returns the money and the spending to where they came from.',
        nl: 'Plannen: de pot telt nu mee wat de periode al uitgaf — een plan halverwege de periode toont je saldo plus wat eruit ging, en jij bepaalt welke al betaalde onderwerpen je vult. Niets wordt meer vanzelf gevuld. Het ongeplande paneel plant alleen nog; de voorgestelde bedragen zeggen dat je erop kunt tikken; "Opnieuw beginnen" in het menu verwijdert elk onderwerp en zet het geld en de uitgaven terug waar ze vandaan kwamen.',
        tr: 'Planlama: havuz artık dönemin zaten harcadığını da sayıyor — dönem ortasında yapılan bir plan bakiyenizi artı çıkanı gösterir ve zaten ödenmiş hangi konuları ayıracağınıza siz karar verirsiniz. Artık hiçbir şey kendiliğinden ayrılmıyor. Planlanmamış paneli yalnızca planlar; önerilen tutarlar dokunulabildiklerini söyler; menüdeki "Baştan başla" her konuyu kaldırır ve parayı ve harcamayı geldikleri yere geri koyar.',
      },
      {
        en: 'Receipts: one receipt can prove several payments — the picker says where a receipt is already attached and still lets you pick it; detaching it from one transaction leaves the others.',
        nl: 'Bonnen: één bon kan meerdere betalingen bewijzen — de kiezer zegt waar een bon al aan hangt en laat je hem toch kiezen; losmaken van één transactie laat de andere staan.',
        tr: 'Fişler: tek bir fiş birkaç ödemeyi kanıtlayabilir — seçici bir fişin zaten nereye bağlı olduğunu söyler ve yine de seçmenize izin verir; bir işlemden ayırmak diğerlerini korur.',
      },
      {
        en: 'Sign-in: the phone no longer loses its session once a day (its refresh token stops rotating; the operator applies it with a Bootstrap), the phone never opens the system sign-in prompt by itself, and "Use another account" with Google now shows Google’s account chooser.',
        nl: 'Inloggen: de telefoon verliest zijn sessie niet meer dagelijks (zijn vernieuwingstoken roteert niet meer; de beheerder past het toe met een Bootstrap), de telefoon opent nooit meer uit zichzelf het systeeminlogvenster, en "Een ander account" met Google toont nu Googles accountkeuze.',
        tr: 'Giriş: telefon oturumunu artık günde bir kaybetmiyor (yenileme belirteci artık dönmüyor; operatör bunu bir Bootstrap ile uygular), telefon sistem giriş istemini kendiliğinden açmıyor ve Google ile "Başka bir hesap" artık Google’ın hesap seçicisini gösteriyor.',
      },
      {
        en: 'Bank feeds: a bank’s daily request limit no longer ends a connection — the night sync stands down and tries again; a missed night catches up the same day; reconnecting replaces the old connection instead of running beside it; an account a friend shares no longer reads "not fetched any more" on your device.',
        nl: 'Bankfeeds: de daglimiet van een bank beëindigt een verbinding niet meer — de nachtsync wacht en probeert opnieuw; een gemiste nacht haalt dezelfde dag in; opnieuw verbinden vervangt de oude verbinding in plaats van ernaast te draaien; een rekening die een vriend deelt leest op jouw toestel niet meer als "niet meer opgehaald".',
        tr: 'Banka akışları: bir bankanın günlük istek sınırı artık bir bağlantıyı bitirmiyor — gece eşitlemesi bekler ve yeniden dener; kaçırılan bir gece aynı gün telafi edilir; yeniden bağlanmak eskisinin yanında çalışmak yerine onu değiştirir; bir arkadaşın paylaştığı hesap cihazınızda artık "artık alınmıyor" diye okunmuyor.',
      },
    ],
  },
  {
    version: '5.17.0',
    date: '2026-10-07',
    items: [
      {
        en: 'Planning funds faster: tap a "Needs" chip to fund that subject to its target in one go, or "Fund all" in a segment’s header for every subject at once. Going beyond what the pool holds asks once a day. An unplanned main opens its own sheet: set money aside for it right there (it becomes an expense subject, already funded by what you spent) or plan it with a target.',
        nl: 'Plannen vult sneller: tik op een "Nodig"-chip om dat onderwerp in één keer tot zijn doel te vullen, of "Alles vullen" in de kop van een segment voor elk onderwerp tegelijk. Verder gaan dan de pot heeft vraagt één keer per dag. Een ongeplande hoofdcategorie opent haar eigen paneel: zet er ter plekke geld voor apart (het wordt een uitgavenonderwerp, al gevuld met wat je uitgaf) of plan het met een doel.',
        tr: 'Planlama daha hızlı ayırıyor: bir "Gerekli" çipine dokunarak o konuyu tek seferde hedefine kadar ayırın ya da bir bölümün başlığındaki "Tümünü ayır" ile her konuyu birden. Havuzda olanın ötesine geçmek günde bir kez sorulur. Planlanmamış bir ana kategori kendi panelini açar: orada hemen para ayırın (harcadığınız kadarı ayrılmış bir gider konusu olur) ya da bir hedefle planlayın.',
      },
      {
        en: '"Skip this period" replaces "Not this period" and shows only where nothing is actually due this period — a yearly cost spread over months, a goal far off; a skipped row reads dimmed but stays tappable. The add-source sheet keeps its pick per segment.',
        nl: '"Deze periode overslaan" vervangt "Niet deze periode" en verschijnt alleen waar deze periode echt niets vervalt — een jaarlijkse last gespreid over maanden, een doel ver weg; een overgeslagen rij leest gedimd maar blijft aantikbaar. Het toevoegpaneel houdt zijn keuze per segment.',
        tr: '"Bu dönemi atla", "Bu dönem değil"in yerini alıyor ve yalnızca bu dönem gerçekten hiçbir şeyin düşmediği yerde görünüyor — aylara yayılmış yıllık bir gider, uzak bir hedef; atlanan satır soluk okunur ama dokunulabilir kalır. Ekleme paneli seçimini bölüme göre tutar.',
      },
      {
        en: 'Invitation-only sign-up: an environment can close registration — new people come in through an invitation link the admin mints; opening it creates their account, and afterwards Google, Apple or e-mail sign-in all work.',
        nl: 'Aanmelden op uitnodiging: een omgeving kan de registratie sluiten — nieuwe mensen komen binnen via een uitnodigingslink die de beheerder aanmaakt; die openen maakt hun account aan, en daarna werkt inloggen met Google, Apple of e-mail.',
        tr: 'Davetle kayıt: bir ortam kaydı kapatabilir — yeni kişiler yöneticinin oluşturduğu bir davet bağlantısıyla gelir; açmak hesaplarını oluşturur ve sonra Google, Apple ya da e-posta ile giriş çalışır.',
      },
      {
        en: 'bol.com: a page that carries one failed field beside its orders is read instead of refused — the "party changed its site" after every sync on the phone is gone.',
        nl: 'bol.com: een pagina met één mislukt veld naast de bestellingen wordt gelezen in plaats van geweigerd — het "de partij veranderde zijn site" na elke sync op de telefoon is weg.',
        tr: 'bol.com: siparişlerin yanında tek bir hatalı alan taşıyan sayfa reddedilmek yerine okunuyor — telefondaki her eşitlemeden sonra çıkan "taraf sitesini değiştirdi" gitti.',
      },
    ],
  },
  {
    version: '5.16.0',
    date: '2026-10-07',
    items: [
      {
        en: 'Planning counts money you already spent only once: a subject you plan mid-period starts funded by what the period already paid for it, and the pool is asked only for what is still held — a bill already paid reads Funded, not "Over by". A target of 0 is fine while you do not know yet, the suggestions read as a label over the amount, several recurring costs, loans or goals are added at once, and every segment folds into one line that this device remembers.',
        nl: 'Plannen telt geld dat je al uitgaf maar één keer: een onderwerp dat je midden in de periode plant begint gevuld met wat de periode er al aan betaalde, en de pot wordt alleen gevraagd om wat nog vastgehouden wordt — een al betaalde rekening leest Gevuld, niet "Over met". Een doel van 0 mag zolang je het nog niet weet, de suggesties lezen als een label boven het bedrag, meerdere vaste lasten, leningen of doelen voeg je in één keer toe, en elk segment klapt dicht tot één regel die dit apparaat onthoudt.',
        tr: 'Planlama, zaten harcadığınız parayı yalnızca bir kez sayar: dönem ortasında planladığınız bir konu, dönemin ona zaten ödediği kadar ayrılmış olarak başlar ve havuzdan yalnızca hâlâ tutulan kısım istenir — ödenmiş bir fatura "Aşıldı" değil, Ayrıldı okunur. Henüz bilmiyorken 0 hedef olabilir, öneriler tutarın üstünde bir etiket olarak okunur, birkaç sabit gider, borç ya da hedef tek seferde eklenir ve her bölüm bu cihazın hatırladığı tek bir satıra katlanır.',
      },
      {
        en: 'ING: the card’s repayments and the loan and savings movements no longer land a second time after a new sign-in — the copies that were already there are taken back out, the one you paired or categorised stays. The counterparty picker now finds the repayment that already points at your checking account, takes the full height, and the detail names the counter account the way your space does, with its number underneath.',
        nl: 'ING: de aflossingen van de kaart en de bewegingen op lening en spaarrekening landen niet meer een tweede keer na een nieuwe inlog — de kopieën die er al waren worden weggehaald, degene die je koppelde of categoriseerde blijft. De tegenpartijkiezer vindt nu de aflossing die al naar je betaalrekening wijst, neemt de volle hoogte, en het detail noemt de tegenrekening zoals je space dat doet, met het nummer eronder.',
        tr: 'ING: kartın geri ödemeleri ile kredi ve tasarruf hareketleri yeni bir girişten sonra artık ikinci kez düşmüyor — zaten var olan kopyalar kaldırılıyor, eşleştirdiğiniz ya da kategorilediğiniz kalıyor. Karşı taraf seçici artık vadesiz hesabınızı zaten gösteren geri ödemeyi buluyor, tam yüksekliği alıyor ve ayrıntı, karşı hesabı alanınızın adlandırdığı gibi, numarası altında olacak şekilde gösteriyor.',
      },
      {
        en: 'Signing in: no more "Offline" for the first seconds after a sign-in, a bank whose own login lapsed no longer reads as your munni session expiring, and an expired session heals by itself once the device is back. Before Logto you now choose: continue as the account this device used last, or use another account.',
        nl: 'Inloggen: geen "Offline" meer in de eerste seconden na het inloggen, een bank waarvan de eigen login verliep leest niet meer als een verlopen munni-sessie, en een verlopen sessie herstelt vanzelf zodra het apparaat terug is. Vóór Logto kies je nu: doorgaan als het account dat dit apparaat het laatst gebruikte, of een ander account gebruiken.',
        tr: 'Giriş: girişten sonraki ilk saniyelerde artık "Çevrimdışı" yok, kendi oturumu dolan bir banka artık munni oturumunuzun bittiği gibi okunmuyor ve süresi dolan oturum cihaz geri gelince kendiliğinden toparlanıyor. Logto’dan önce artık seçiyorsunuz: bu cihazın son kullandığı hesapla devam et ya da başka hesap kullan.',
      },
      {
        en: 'Connections: a sign-in that failed keeps what you typed and offers Try again; "Sign in again" in a connection’s menu takes a new password without removing the connection; "Always report failures" is honoured everywhere and a question you closed waits under the connection’s card. bol.com gets past its language chooser.',
        nl: 'Koppelingen: een mislukte inlog houdt wat je typte en biedt Opnieuw proberen; "Opnieuw inloggen" in het menu van een koppeling neemt een nieuw wachtwoord zonder de koppeling te verwijderen; "Fouten altijd melden" geldt overal en een vraag die je sloot wacht onder de kaart van de koppeling. bol.com komt langs zijn taalkeuze.',
        tr: 'Bağlantılar: başarısız bir giriş yazdıklarınızı tutuyor ve Yeniden dene sunuyor; bir bağlantının menüsündeki "Yeniden giriş yap" bağlantıyı kaldırmadan yeni şifre alıyor; "Hataları her zaman bildir" her yerde geçerli ve kapattığınız soru bağlantının kartının altında bekliyor. bol.com dil seçimini geçiyor.',
      },
      {
        en: 'Receipts: the search you got on the review card — suggestions first, then every receipt behind a search and the shops’ chips — is on the transaction detail too, and it shows which receipt is attached so you can change it.',
        nl: 'Bonnen: het zoeken dat je op de beoordelingskaart kreeg — eerst suggesties, dan elke bon achter een zoekveld en de winkelchips — zit nu ook op het transactiedetail, en het laat zien welke bon gekoppeld is zodat je die kunt wisselen.',
        tr: 'Fişler: inceleme kartındaki arama — önce öneriler, sonra arama ve mağaza çipleri arkasındaki tüm fişler — artık işlem ayrıntısında da var ve hangi fişin bağlı olduğunu gösteriyor, böylece değiştirebilirsiniz.',
      },
      {
        en: 'Small things: the reimbursement link screen lost its squeezed "looks like the match" line and folds the category impact under the bar, with each transaction in its own card; the "drag to frame" hint reads under the picture instead of over it.',
        nl: 'Kleine dingen: het koppelscherm voor vergoedingen verloor zijn platgedrukte regel "lijkt de match" en klapt de categorie-impact dicht onder de balk, met elke transactie in een eigen kaart; de hint "sleep om te kadreren" staat onder de foto in plaats van erover.',
        tr: 'Küçük şeyler: geri ödeme bağlama ekranı sıkışık "eşleşme gibi" satırını kaybetti ve kategori etkisini çubuğun altına, her işlem kendi kartında olacak şekilde katlıyor; "çerçevelemek için sürükle" ipucu resmin üstünde değil altında okunuyor.',
      },
    ],
  },
  {
    version: '5.15.0',
    date: '2026-10-06',
    items: [
      {
        en: 'Every period side by side: This period on Home gained See all — page through earlier periods, see the six tiles for each, and a chart per tile shows how you are doing against the periods before.',
        nl: 'Elke periode naast elkaar: Deze periode op Start kreeg Alles bekijken — blader door eerdere periodes, zie de zes tegels van elk, en een grafiek per tegel laat zien hoe je het doet ten opzichte van de periodes ervoor.',
        tr: 'Her dönem yan yana: Ana ekrandaki Bu dönem kutusuna Tümünü gör eklendi — önceki dönemleri gezin, her birinin altı kutusunu görün; kutu başına bir grafik önceki dönemlere göre nasıl gittiğinizi gösterir.',
      },
      {
        en: 'The review card now suggests the receipt that fits a purchase and attaches it when you confirm — open the Receipt row to pick another from every receipt, filtered by shop, or none. Opening a receipt from the card brings you back to the same card.',
        nl: 'De beoordelingskaart stelt nu de bon voor die bij een aankoop past en koppelt die zodra je bevestigt — open de rij Bon om een andere te kiezen uit alle bonnen, gefilterd op winkel, of geen. Een bon openen vanaf de kaart brengt je terug naar dezelfde kaart.',
        tr: 'İnceleme kartı artık bir alışverişe uyan fişi öneriyor ve onayladığınızda bağlıyor — Fiş satırını açıp mağazaya göre süzülmüş tüm fişlerden başka birini ya da hiçbirini seçebilirsiniz. Karttan bir fiş açmak sizi aynı karta geri getirir.',
      },
      {
        en: 'Filters take an amount range, a recurring cost links a payment from its own screen (the charges around its due dates first, a search over everything), and the category picker fills the screen with its search pinned at the top.',
        nl: 'Filters nemen een bedragbereik, een vaste last koppelt een betaling vanaf zijn eigen scherm (eerst de afschrijvingen rond de vervaldata, dan zoeken in alles), en de categoriekiezer vult het scherm met de zoekbalk vastgezet bovenaan.',
        tr: 'Filtreler tutar aralığı alıyor, sabit bir gider kendi ekranından ödeme bağlıyor (önce vade tarihleri civarındaki ödemeler, sonra her şeyde arama) ve kategori seçici, aramayı üstte sabitleyerek ekranı dolduruyor.',
      },
      {
        en: 'Frame your space’s picture: drag it inside the circle and pinch or slide to zoom — every list shows the circle you chose. Invoices open in a full-height viewer drawn at the screen’s width, with zoom.',
        nl: 'Kadreer de foto van je space: sleep hem in de cirkel en knijp of schuif om te zoomen — elke lijst toont de cirkel die je koos. Facturen openen in een weergave op volle hoogte, getekend op schermbreedte, met zoom.',
        tr: 'Alanınızın resmini çerçeveleyin: daireye sürükleyin, yakınlaştırmak için sıkıştırın ya da kaydırın — her liste seçtiğiniz daireyi gösterir. Faturalar ekran genişliğinde çizilen, yakınlaştırmalı tam boy bir görüntüleyicide açılır.',
      },
      {
        en: 'A small pill on Home counts the changes still waiting to sync — they go out by themselves once you are online. New: a Gift category under Income; fetched receipts fold per shop.',
        nl: 'Een kleine pil op Start telt de wijzigingen die nog wachten op sync — ze gaan vanzelf weg zodra je online bent. Nieuw: een categorie Cadeau onder Inkomsten; opgehaalde bonnen klappen per winkel in.',
        tr: 'Ana ekrandaki küçük bir rozet eşitlenmeyi bekleyen değişiklikleri sayar — çevrimiçi olunca kendiliğinden gider. Yeni: Gelir altında Hediye kategorisi; getirilen fişler mağaza başına katlanır.',
      },
      {
        en: 'Fixes: a confirmed card slides away once instead of twice on a phone, the remove-connection question no longer hides behind its sheet, and bol.com signs in again past its cookie wall.',
        nl: 'Fixes: een bevestigde kaart schuift op een telefoon één keer weg in plaats van twee, de vraag bij het verwijderen van een koppeling verstopt zich niet meer achter zijn paneel, en bol.com logt weer in voorbij zijn cookiemuur.',
        tr: 'Düzeltmeler: onaylanan kart telefonda iki kez değil bir kez kayıyor, bağlantıyı kaldırma sorusu artık panelinin arkasına saklanmıyor ve bol.com çerez duvarını geçip yeniden giriş yapıyor.',
      },
    ],
  },
  {
    version: '5.14.0',
    date: '2026-10-06',
    items: [
      {
        en: 'Behind the scenes: the connector lab can now prove that a household agent keeps a login and reuses it on the next sync — so a connection that should stay signed in gets checked before you notice.',
        nl: 'Achter de schermen: het connector-lab kan nu aantonen dat een huishoud-agent een login bewaart en bij de volgende synchronisatie hergebruikt — zo wordt een koppeling die ingelogd hoort te blijven gecontroleerd voordat jij het merkt.',
        tr: 'Perde arkasında: bağlayıcı laboratuvarı artık bir ev aracısının bir girişi sakladığını ve sonraki eşitlemede yeniden kullandığını kanıtlayabiliyor — böylece oturumda kalması gereken bir bağlantı sen fark etmeden kontrol edilir.',
      },
      {
        en: 'Behind the scenes: the connector lab can also turn an explored site into the starting files for a new connection — so a shop or bank you ask for gets built faster.',
        nl: 'Achter de schermen: het connector-lab kan een verkende site ook omzetten in de startbestanden voor een nieuwe koppeling — zo wordt een winkel of bank waar je om vraagt sneller gebouwd.',
        tr: 'Perde arkasında: bağlayıcı laboratuvarı keşfedilen bir siteyi yeni bir bağlantının başlangıç dosyalarına da dönüştürebiliyor — böylece istediğin bir mağaza ya da banka daha hızlı kurulur.',
      },
    ],
  },
  {
    version: '5.13.0',
    date: '2026-10-06',
    items: [
      {
        en: 'Behind the scenes: the connector lab can now record a test run and explore a site that has no connection yet — so new parties get built faster and a broken one gets fixed sooner. Your own syncs are never recorded.',
        nl: 'Achter de schermen: het connector-lab kan nu een testrun opnemen en een site verkennen die nog geen koppeling heeft — zo worden nieuwe partijen sneller gebouwd en een kapotte eerder hersteld. Je eigen synchronisaties worden nooit opgenomen.',
        tr: 'Perde arkasında: bağlayıcı laboratuvarı artık bir test çalışmasını kaydedebiliyor ve henüz bağlantısı olmayan bir siteyi keşfedebiliyor — böylece yeni taraflar daha hızlı kurulur, bozulan biri daha erken onarılır. Kendi eşitlemelerin asla kaydedilmez.',
      },
    ],
  },
  {
    version: '5.12.0',
    date: '2026-10-06',
    items: [
      {
        en: 'Behind the scenes: the people who run munni got a test bench in the connector lab — they can sign in to a party themselves, answer its questions, fetch and read what comes back, and turn that connection into the canary that watches the party for you.',
        nl: 'Achter de schermen: de mensen die munni draaien kregen een testbank in het connector-lab — ze kunnen zelf bij een partij inloggen, haar vragen beantwoorden, ophalen en lezen wat terugkomt, en die koppeling tot de kanarie maken die de partij voor jou in de gaten houdt.',
        tr: 'Perde arkasında: munni’yi işletenler bağlayıcı laboratuvarında bir test tezgâhı edindi — bir tarafa kendileri giriş yapabilir, sorularını yanıtlayabilir, gelenleri çekip okuyabilir ve o bağlantıyı tarafı senin için izleyen kanaryaya dönüştürebilir.',
      },
    ],
  },
  {
    version: '5.11.0',
    date: '2026-10-06',
    items: [
      {
        en: 'A shop fetch you closed the app on is picked up where it left off instead of starting over — no more "Fetching…" that never ends, and one fetch at a time per connection.',
        nl: 'Een winkelophaling waarbij je de app sloot, gaat verder waar hij was in plaats van opnieuw te beginnen — geen eindeloos "Ophalen…" meer, en één ophaling tegelijk per koppeling.',
        tr: 'Uygulamayı kapattığın bir mağaza alımı baştan başlamak yerine kaldığı yerden sürüyor — artık bitmeyen "Alınıyor…" yok ve bağlantı başına tek alım.',
      },
      {
        en: 'When a party’s run fails, munni may ask "Report this failure?" — yes sends the last picture of the page (secret fields hidden) to the people who run munni for a month, no deletes it; a connection’s menu can answer once and for all.',
        nl: 'Als een partij faalt, vraagt munni soms "Deze storing melden?" — ja stuurt de laatste afbeelding van de pagina (geheime velden verborgen) een maand naar de mensen die munni draaien, nee verwijdert hem; het menu van een koppeling kan het eens en voor altijd beantwoorden.',
        tr: 'Bir tarafın çalışması başarısız olduğunda munni "Bu hata bildirilsin mi?" diye sorabilir — evet sayfanın son görüntüsünü (gizli alanlar gizli) bir aylığına munni’yi işletenlere gönderir, hayır siler; bir bağlantının menüsü bunu bir kez ve tamamen yanıtlayabilir.',
      },
      {
        en: 'Debt Payment adds up: a repayment and its counterpart on the other account count once. The drill lists what counts; "Show linked transactions" shows each pair together, and opening the counterpart stays inside the overview.',
        nl: 'Schuldaflossing telt kloppend op: een aflossing en haar tegenpost op de andere rekening tellen één keer. De detailpagina toont wat telt; "Gekoppelde transacties tonen" zet elk paar bij elkaar, en de tegenpost openen blijft binnen het overzicht.',
        tr: 'Borç ödemesi doğru toplanıyor: bir geri ödeme ile diğer hesaptaki karşılığı bir kez sayılıyor. Ayrıntı yalnızca sayılanları listeler; "Bağlantılı işlemleri göster" her çifti bir arada gösterir ve karşılığı açmak genel bakışın içinde kalır.',
      },
    ],
  },
  {
    version: '5.10.0',
    date: '2026-10-06',
    items: [
      {
        en: 'Behind the scenes: the people who run munni got a connector lab, where every party’s health, the browser agents and the canaries are watched from one place — the groundwork for fixing a party faster when it changes its site.',
        nl: 'Achter de schermen: de mensen die munni draaien kregen een connector-lab, waar de gezondheid van elke partij, de browseragents en de kanaries vanuit één plek bewaakt worden — het fundament om een partij sneller te herstellen als die haar site verandert.',
        tr: 'Perde arkasında: munni’yi işletenler bir bağlayıcı laboratuvarı edindi; her tarafın sağlığı, tarayıcı ajanları ve kanaryalar tek yerden izleniyor — sitesini değiştiren bir tarafı daha hızlı onarmanın temeli.',
      },
    ],
  },
  {
    version: '5.9.0',
    date: '2026-10-06',
    items: [
      {
        en: 'Totals add up again: Earned and Spent now read exactly the groups they list — expected and received reimbursements show under their own Reimbursement group, and the settled part of a reimbursed cost stays out on both sides.',
        nl: 'De totalen kloppen weer: Verdiend en Uitgegeven tellen precies de groepen die ze tonen — verwachte en ontvangen terugbetalingen staan onder hun eigen groep Terugbetaling, en het verrekende deel van een terugbetaalde uitgave blijft aan beide kanten buiten beeld.',
        tr: 'Toplamlar yeniden tutuyor: Kazanılan ve Harcanan artık tam olarak listeledikleri grupları okuyor — beklenen ve alınan geri ödemeler kendi Geri ödeme grubunun altında görünüyor ve geri ödenen bir harcamanın kapatılan kısmı iki tarafta da dışarıda kalıyor.',
      },
      {
        en: '“Reimbursed” is never suggested anymore — it only ever comes from an actual reimbursement link — and a card whose categories already stand no longer asks you to pick one first.',
        nl: '“Terugbetaald” wordt nooit meer voorgesteld — die categorie komt alleen nog via een echte terugbetalingskoppeling — en een kaart waarvan de categorieën al staan vraagt je niet meer eerst een categorie te kiezen.',
        tr: '“Geri ödendi” artık asla önerilmiyor — yalnızca gerçek bir geri ödeme bağlantısından geliyor — ve kategorileri zaten duran bir kart artık önce bir kategori seçmeni istemiyor.',
      },
      {
        en: 'A credit card is a regular account too: its rows can take transfers and ordinary categories next to the debt story.',
        nl: 'Een creditcard is ook een gewone rekening: haar regels kunnen naast het schuldverhaal ook overboekingen en gewone categorieën krijgen.',
        tr: 'Kredi kartı da sıradan bir hesaptır: satırları borç hikâyesinin yanında transferleri ve sıradan kategorileri de alabilir.',
      },
      {
        en: 'Nobody gets kicked out anymore: when the server refuses your session, munni keeps working on this device and the banner offers a sign-in.',
        nl: 'Niemand wordt er meer uitgegooid: als de server je sessie weigert, blijft munni op dit apparaat werken en biedt de balk een aanmelding aan.',
        tr: 'Artık kimse dışarı atılmıyor: sunucu oturumunu reddettiğinde munni bu cihazda çalışmaya devam ediyor ve şerit bir giriş sunuyor.',
      },
      {
        en: 'The overview keeps your place: coming back from a category leaves the group open and the list where it was, and the focus ring hugs the card.',
        nl: 'Het overzicht onthoudt je plek: terug uit een categorie blijft de groep open en staat de lijst waar hij stond, en de focusrand volgt de kaart.',
        tr: 'Genel bakış yerini koruyor: bir kategoriden dönünce grup açık, liste olduğu yerde kalıyor ve odak halkası kartı sarıyor.',
      },
      {
        en: 'bol.com works again: the sign-in makes bol’s own page reveal its current order query, and a stale one asks for a sign-in instead of claiming the site changed. A transaction linked to a recurring cost takes that cost’s category back.',
        nl: 'bol.com werkt weer: de aanmelding laat bol’s eigen pagina de huidige bestelquery prijsgeven, en een verouderde vraagt om een aanmelding in plaats van te beweren dat de site veranderd is. Een transactie gekoppeld aan terugkerende kosten neemt de categorie van die kosten terug.',
        tr: 'bol.com yeniden çalışıyor: giriş, bol’un kendi sayfasına güncel sipariş sorgusunu söyletiyor ve eskimiş bir sorgu sitenin değiştiğini iddia etmek yerine giriş istiyor. Yinelenen bir gidere bağlı işlem o giderin kategorisini geri alıyor.',
      },
    ],
  },
  {
    version: '5.8.0',
    date: '2026-10-06',
    items: [
      {
        en: 'Your categorisations are back. A bank fetch had quietly overwritten an evening of work with its own guesses; every choice a device had filed is restored, and a guess can never outrank your own choice again.',
        nl: 'Je categorieën zijn terug. Een bankophaling had stilletjes een avond werk overschreven met eigen gissingen; elke keuze die een apparaat had vastgelegd is hersteld, en een gissing kan nooit meer boven je eigen keuze staan.',
        tr: 'Kategorilerin geri geldi. Bir banka çekimi bir akşamlık çalışmayı sessizce kendi tahminleriyle üzerine yazmıştı; bir cihazın kaydettiği her seçim geri getirildi ve bir tahmin bir daha senin seçiminin önüne geçemez.',
      },
      {
        en: 'Receipts ask first. A fetched receipt never attaches by itself: the review card asks (yes, no, or another receipt), transactions you already reviewed list their matches under Matches to check and on Home, and a match opens both the receipt and the transaction so you can compare.',
        nl: 'Bonnen vragen eerst. Een opgehaalde bon koppelt zichzelf nooit: de beoordelingskaart vraagt het (ja, nee, of een andere bon), transacties die je al beoordeeld hebt tonen hun matches onder Te controleren matches en op Start, en een match opent zowel de bon als de transactie om te vergelijken.',
        tr: 'Fişler önce sorar. Çekilen bir fiş kendiliğinden asla bağlanmaz: inceleme kartı sorar (evet, hayır ya da başka bir fiş), zaten incelediğin işlemler eşleşmelerini Kontrol edilecek eşleşmeler altında ve Ana sayfada gösterir, ve bir eşleşme karşılaştırman için hem fişi hem işlemi açar.',
      },
      {
        en: 'The review card’s counter transaction is yours to change — re-point it or release it, even a remembered one — and a remembered counterparty fills in its category instead of leaving the card on “Pick a category”.',
        nl: 'De tegentransactie op de beoordelingskaart is van jou — wijs hem opnieuw toe of laat hem los, ook een onthouden paar — en een onthouden tegenpartij vult de categorie in plaats van de kaart op “Kies een categorie” te laten staan.',
        tr: 'İnceleme kartındaki karşı işlem senin elinde — hatırlanan bir eşleşme dahil yeniden yönlendir ya da bırak — ve hatırlanan bir karşı taraf kartı “Bir kategori seç”te bırakmak yerine kategorisini doldurur.',
      },
      {
        en: 'A linked bank feed (Enable Banking, GoCardless) is never overruled by a bank login or a statement import on the same account, and a statement for an account a party already feeds asks before it adds its rows.',
        nl: 'Een gekoppelde bankfeed (Enable Banking, GoCardless) wordt nooit overruled door een bank-login of een afschriftimport op dezelfde rekening, en een afschrift voor een rekening die al gevuld wordt vraagt eerst voordat het zijn regels toevoegt.',
        tr: 'Bağlı bir banka akışı (Enable Banking, GoCardless) aynı hesapta bir banka girişi ya da ekstre içe aktarımı tarafından asla geçersiz kılınmaz; zaten beslenen bir hesaba ait ekstre satırlarını eklemeden önce sorar.',
      },
      {
        en: 'In the live sign-in view, typed text arrives one character at a time — a verification code fills its boxes one digit each. Amazon: a digital order no longer ends the whole fetch.',
        nl: 'In de live aanmeldweergave komt getypte tekst teken voor teken aan — een controlecode vult zijn vakjes cijfer voor cijfer. Amazon: een digitale bestelling beëindigt niet langer de hele ophaling.',
        tr: 'Canlı oturum açma görünümünde yazılan metin karakter karakter ulaşır — bir doğrulama kodu kutularını rakam rakam doldurur. Amazon: dijital bir sipariş artık tüm çekimi bitirmiyor.',
      },
      {
        en: 'Recurring costs say how many days are left (“Due in 12 days”) next to the next date; a credit settled only in part keeps the rest editable; a dinner partly paid back wears the dinner’s icon, not “Multiple categories”.',
        nl: 'Terugkerende kosten zeggen hoeveel dagen nog (“Over 12 dagen”) naast de volgende datum; een deels verrekende ontvangst houdt de rest bewerkbaar; een deels terugbetaald etentje draagt het icoon van het etentje, niet “Meerdere categorieën”.',
        tr: 'Yinelenen maliyetler bir sonraki tarihin yanında kaç gün kaldığını söyler (“12 gün sonra”); kısmen kapatılan bir alacak kalanını düzenlenebilir tutar; kısmen geri ödenen bir akşam yemeği “Birden fazla kategori” yerine yemeğin simgesini taşır.',
      },
      {
        en: 'Fewer false alarms: an outage at the sign-in server no longer logs you out, and only what still fails after munni handled it reaches the crash tracker — the connector platform now reports there too.',
        nl: 'Minder vals alarm: een storing bij de aanmeldserver logt je niet meer uit, en alleen wat na munni’s afhandeling nog steeds mislukt bereikt de crashtracker — ook het connectorplatform meldt zich daar nu.',
        tr: 'Daha az yanlış alarm: oturum açma sunucusundaki bir kesinti artık oturumunu kapatmıyor ve yalnızca munni’nin ele almasından sonra hâlâ başarısız olanlar çökme izleyicisine ulaşıyor — bağlayıcı platformu da artık oraya rapor veriyor.',
      },
    ],
  },
  {
    version: '5.7.1',
    date: '2026-10-05',
    items: [
      {
        en: 'The review card shows a picked counter transaction in its own currency — a $35.88 PayPal leg no longer reads as euros.',
        nl: 'De beoordelingskaart toont een gekozen tegentransactie in haar eigen valuta — een PayPal-zijde van $35,88 leest niet meer als euro’s.',
        tr: 'İnceleme kartı seçilen karşı işlemi kendi para biriminde gösteriyor — 35,88 $’lık bir PayPal bacağı artık avro olarak okunmuyor.',
      },
      {
        en: 'Signing in to a shop on the web is sturdier: one follower per sign-in, and a browser that keeps no site data now says so instead of nothing happening. The hourly limit on syncs is wide enough for a day of use.',
        nl: 'Aanmelden bij een winkel op het web is robuuster: één volger per aanmelding, en een browser die geen sitegegevens bewaart zegt dat nu in plaats van dat er niets gebeurt. De uurlimiet op synchronisaties is ruim genoeg voor een dag gebruik.',
        tr: 'Web’de bir mağazaya oturum açmak daha sağlam: oturum başına tek izleyici ve site verisi saklamayan bir tarayıcı artık hiçbir şey olmamak yerine bunu söylüyor. Eşitlemelerdeki saatlik sınır bir günlük kullanıma yetecek kadar geniş.',
      },
    ],
  },
  {
    version: '5.7.0',
    date: '2026-10-05',
    items: [
      {
        en: 'A bank account that no connection fetches any more now says so — on the account, and in the Connections hub — with a Reconnect door. Reconnecting keeps the account and its history.',
        nl: 'Een bankrekening die geen enkele verbinding nog ophaalt zegt dat nu — op de rekening en in de Verbindingen-hub — met een knop om opnieuw te verbinden. Opnieuw verbinden behoudt de rekening en haar geschiedenis.',
        tr: 'Artık hiçbir bağlantının almadığı bir banka hesabı bunu şimdi söylüyor — hesapta ve Bağlantılar merkezinde — yeniden bağlanma kapısıyla. Yeniden bağlanmak hesabı ve geçmişini korur.',
      },
      {
        en: 'The Spent, Income, Savings and Invested overviews start at the current period again once you have been back Home or on another tab. Stepping into a category or a transaction and back still keeps the period you chose.',
        nl: 'De overzichten Uitgegeven, Inkomen, Sparen en Belegd beginnen weer bij de huidige periode zodra je terug op Start of op een ander tabblad bent geweest. Een categorie of transactie openen en terug houdt de gekozen periode nog steeds vast.',
        tr: 'Harcanan, Gelir, Birikim ve Yatırım görünümleri, Ana sayfaya ya da başka bir sekmeye dönüp geldiğinde yeniden mevcut dönemden başlıyor. Bir kategoriye ya da işleme girip çıkmak seçtiğin dönemi hâlâ koruyor.',
      },
      {
        en: 'A new Activities category under Entertainment, for the escape room, the bowling night and the zoo — suggested automatically on matching names.',
        nl: 'Een nieuwe categorie Activiteiten onder Entertainment, voor de escape room, het bowlingavondje en de dierentuin — automatisch voorgesteld bij passende namen.',
        tr: 'Eğlence altında yeni bir Aktiviteler kategorisi: kaçış odası, bowling gecesi ve hayvanat bahçesi için — eşleşen adlarda otomatik önerilir.',
      },
      {
        en: '“Apply to similar” now recognises the same shop when the bank glues a date or a time to its name, so one category reaches every visit.',
        nl: '“Toepassen op vergelijkbare” herkent nu dezelfde winkel als de bank een datum of tijd aan de naam plakt, zodat één categorie elk bezoek bereikt.',
        tr: '“Benzerlerine uygula” artık banka adın yanına tarih ya da saat yapıştırsa da aynı mağazayı tanıyor; böylece tek bir kategori her ziyarete ulaşıyor.',
      },
      {
        en: 'Goals say how much is still to add, and the pace follows your space’s own period: a goal due next period asks for two halves, this period and the next, instead of the whole amount at once.',
        nl: 'Doelen laten zien hoeveel er nog bij moet, en het tempo volgt de periode van je space: een doel voor volgende periode vraagt twee helften, deze periode en de volgende, in plaats van het hele bedrag ineens.',
        tr: 'Hedefler daha ne kadar eklenmesi gerektiğini söylüyor ve tempo alanının kendi dönemini izliyor: gelecek döneme kadar olan bir hedef, tutarın tamamını bir anda değil, bu dönem ve sonraki için iki yarım istiyor.',
      },
    ],
  },
  {
    version: '5.6.1',
    date: '2026-10-04',
    items: [
      {
        en: 'Bank syncs bring your transactions again. Since 5.5.0 a sync whose account check took a few seconds longer than usual stopped right after it, so the balance moved but the list did not.',
        nl: 'Banksynchronisaties halen je transacties weer op. Sinds 5.5.0 stopte een synchronisatie waarvan de rekeningcontrole een paar seconden langer duurde dan gebruikelijk direct daarna, zodat het saldo wel bewoog maar de lijst niet.',
        tr: 'Banka eşitlemeleri işlemlerini yeniden getiriyor. 5.5.0’dan beri hesap kontrolü her zamankinden birkaç saniye uzun süren bir eşitleme hemen ardından duruyordu; bakiye değişiyor ama liste değişmiyordu.',
      },
    ],
  },
  {
    version: '5.6.0',
    date: '2026-10-04',
    items: [
      {
        en: 'When you upload your own picture for an event, you can now drag it to choose which part shows on the card and the event page, instead of always getting the centre.',
        nl: 'Als je een eigen foto voor een evenement uploadt, kun je die nu slepen om te kiezen welk deel op de kaart en de evenementpagina te zien is, in plaats van altijd het midden.',
        tr: 'Bir etkinlik için kendi fotoğrafını yüklediğinde artık kartta ve etkinlik sayfasında hangi kısmın görüneceğini seçmek için sürükleyebilirsin; her zaman ortası yerine.',
      },
      {
        en: 'Events can receive money now. Attach a reimbursement or a contribution and the event’s figure becomes the net: what it cost you, or — while more came in than went out — the surplus with a plus. The event link is on every transaction’s detail, received money included.',
        nl: 'Evenementen kunnen nu geld ontvangen. Koppel een terugbetaling of een bijdrage en het bedrag van het evenement wordt het netto: wat het je kostte, of — zolang er meer binnenkwam dan uitging — het overschot met een plus. De evenementkoppeling staat op het detail van elke transactie, ontvangen geld inbegrepen.',
        tr: 'Etkinlikler artık para alabilir. Bir geri ödeme veya katkı bağla; etkinliğin rakamı net olur: sana maliyeti ya da — gelen gidenden fazlayken — artı işaretli fazlalık. Etkinlik bağlantısı artık her işlemin detayında, alınan para dahil.',
      },
      {
        en: 'An event now offers the money you received in its date range too (a reimbursement, a contribution), not only what you spent. Transfers between your own accounts stay out.',
        nl: 'Een evenement biedt nu ook het geld aan dat je in de periode ontving (een terugbetaling, een bijdrage), niet alleen wat je uitgaf. Overboekingen tussen je eigen rekeningen blijven erbuiten.',
        tr: 'Bir etkinlik artık tarih aralığında aldığın parayı da (bir geri ödeme, bir katkı) öneriyor; yalnızca harcadıklarını değil. Kendi hesapların arasındaki aktarımlar dışarıda kalır.',
      },
      {
        en: 'Creating or editing a space: once a picture is set, the symbol and color pickers now look asleep (faded, grey) instead of only refusing taps.',
        nl: 'Een space maken of bewerken: zodra er een foto is ingesteld, zien de symbool- en kleurkiezers er nu uit alsof ze slapen (vervaagd, grijs) in plaats van alleen tikken te weigeren.',
        tr: 'Alan oluştururken veya düzenlerken: bir fotoğraf ayarlandığında simge ve renk seçiciler artık yalnızca dokunmayı reddetmek yerine uykuda görünür (soluk, gri).',
      },
      {
        en: 'When a munni version is too old for the server, the app now asks you to update before going on, instead of quietly working on data the server would refuse.',
        nl: 'Als een munni-versie te oud is voor de server, vraagt de app je nu om bij te werken voordat je verdergaat, in plaats van stilletjes door te werken aan gegevens die de server zou weigeren.',
        tr: 'Bir munni sürümü sunucu için çok eskiyse uygulama artık devam etmeden önce güncellemeni ister; sunucunun reddedeceği verilerle sessizce çalışmaya devam etmek yerine.',
      },
      {
        en: 'Syncing a bank yourself no longer makes munni skip the nightly sync for it. The hub no longer reads “the party asked for a pause” after your own sync.',
        nl: 'Zelf een bank synchroniseren zorgt er niet meer voor dat munni de nachtelijke synchronisatie ervan overslaat. De hub meldt na je eigen synchronisatie niet meer “de partij vroeg om een pauze”.',
        tr: 'Bir bankayı kendin eşitlemek artık munni’nin o banka için gece eşitlemesini atlamasına yol açmıyor. Kendi eşitlemenden sonra merkez artık “taraf mola istedi” demiyor.',
      },
    ],
  },
  {
    version: '5.5.4',
    date: '2026-10-04',
    items: [
      {
        en: 'A space’s accounts screen opens again when it holds an account from the older GoCardless connection; the row names GoCardless as its source.',
        nl: 'Het rekeningenscherm van een space opent weer als er een rekening van de oudere GoCardless-koppeling in staat; de rij noemt GoCardless als bron.',
        tr: 'Bir alanın hesaplar ekranı, eski GoCardless bağlantısından bir hesap içerdiğinde yeniden açılıyor; satır kaynak olarak GoCardless’ı gösterir.',
      },
    ],
  },
  {
    version: '5.5.3',
    date: '2026-10-03',
    items: [
      {
        en: 'When your bank’s app brings you back to munni, the page munni had opened for the consent closes by itself instead of waiting on a spinner.',
        nl: 'Als de app van je bank je terugbrengt naar munni, sluit de pagina die munni voor de toestemming had geopend vanzelf in plaats van op een draaiend wieltje te wachten.',
        tr: 'Bankanın uygulaması seni munni’ye geri getirdiğinde, munni’nin izin için açtığı sayfa bir dönen simgede beklemek yerine kendiliğinden kapanır.',
      },
    ],
  },
  {
    version: '5.5.2',
    date: '2026-10-03',
    items: [
      {
        en: 'Connecting a bank through Enable Banking or GoCardless from the phone app comes back into the app again: on iPhone the bank’s page closes by itself when you are done, on Android the return page opens the app.',
        nl: 'Een bank koppelen via Enable Banking of GoCardless vanuit de telefoon-app komt weer terug in de app: op iPhone sluit de pagina van de bank vanzelf als je klaar bent, op Android opent de terugkeerpagina de app.',
        tr: 'Telefon uygulamasından Enable Banking veya GoCardless ile banka bağlamak yeniden uygulamaya dönüyor: iPhone’da bankanın sayfası işin bitince kendiliğinden kapanır, Android’de dönüş sayfası uygulamayı açar.',
      },
    ],
  },
  {
    version: '5.5.1',
    date: '2026-10-02',
    items: [
      {
        en: 'Connecting a bank through Enable Banking or GoCardless on the phone works again: the bank you tap from the list stays picked, and the list scrolls.',
        nl: 'Een bank koppelen via Enable Banking of GoCardless op de telefoon werkt weer: de bank die je in de lijst aantikt blijft gekozen, en de lijst scrolt.',
        tr: 'Telefonda Enable Banking veya GoCardless üzerinden banka bağlamak yeniden çalışıyor: listeden dokunduğun banka seçili kalır ve liste kayar.',
      },
    ],
  },
  {
    version: '5.5.0',
    date: '2026-10-02',
    items: [
      {
        en: 'Signing in on a party’s page works the way it should: your taps land where you put them, the page no longer freezes, and closing the sheet keeps the sign-in going — the Connections list shows where it stands and takes you back in. A pause the party asked for says until when.',
        nl: 'Inloggen op de pagina van een partij werkt zoals het hoort: je tikken komen aan waar je ze zet, de pagina bevriest niet meer en het sluiten van het venster laat het inloggen doorlopen — de lijst Koppelingen laat zien hoe het ervoor staat en brengt je terug. Een pauze die de partij vroeg zegt tot wanneer.',
        tr: 'Bir tarafın sayfasında giriş yapmak olması gerektiği gibi çalışıyor: dokunuşların koyduğun yere ulaşıyor, sayfa artık donmuyor ve pencereyi kapatmak girişi sürdürüyor — Bağlantılar listesi nerede olduğunu gösterir ve seni geri alır. Tarafın istediği bir mola, ne zamana kadar olduğunu söyler.',
      },
      {
        en: 'A connection is yours, not a space’s: after naming a shop you pick the spaces its receipts may reach — or none for now. Fetched receipts under Connections lists everything your shops handed over, per connection, with the dates covered; a receipt opens full screen with its items and invoice.',
        nl: 'Een koppeling is van jou, niet van een space: na het benoemen van een winkel kies je de spaces die de bonnen mogen zien — of nog geen. Opgehaalde bonnen onder Koppelingen toont alles wat je winkels hebben aangeleverd, per koppeling, met de gedekte datums; een bon opent op het hele scherm met artikelen en factuur.',
        tr: 'Bir bağlantı senindir, bir alanın değil: bir mağazayı adlandırdıktan sonra fişlerinin ulaşabileceği alanları seçersin — ya da şimdilik hiçbirini. Bağlantılar altındaki Alınan fişler, mağazalarının verdiği her şeyi bağlantı başına, kapsanan tarihlerle listeler; bir fiş kalemleri ve faturasıyla tüm ekranda açılır.',
      },
      {
        en: 'A first sync fetches as far back as the party allows, a counter climbs while it runs, and MediaMarkt orders bring their invoice along.',
        nl: 'Een eerste synchronisatie haalt zo ver terug op als de partij toestaat, een teller loopt op zolang het bezig is, en MediaMarkt-bestellingen brengen hun factuur mee.',
        tr: 'İlk eşitleme tarafın izin verdiği kadar geriye gider, sürerken bir sayaç artar ve MediaMarkt siparişleri faturalarını da getirir.',
      },
      {
        en: 'Planning gained an Unplanned segment for what you spent outside the plan, grouped by main category and empty every new period, with a Plan it door; the arrow walks into the periods ahead; Take all back asks first; a weekly cost targets every week of the month. Home keeps Coming up and gained a Recurring block of its own.',
        nl: 'Plannen kreeg een segment Ongepland voor wat je buiten het plan uitgaf, gegroepeerd per hoofdcategorie en elke nieuwe periode leeg, met een deur Plan het; de pijl loopt de periodes vooruit in; Alles terugnemen vraagt eerst; een wekelijkse last mikt op elke week van de maand. Start houdt Binnenkort en kreeg een eigen blok Terugkerend.',
        tr: 'Planlama, plan dışında harcadıkların için ana kategoriye göre gruplanan, her yeni dönemde boşalan ve Planla kapısı olan bir Plansız bölümü kazandı; ok ilerideki dönemlere yürür; Hepsini geri al önce sorar; haftalık bir gider ayın her haftasını hedefler. Ana sayfa Yaklaşanlar’ı korur ve kendi Düzenli bloğunu kazandı.',
      },
    ],
  },
  {
    version: '5.4.0',
    date: '2026-10-01',
    items: [
      {
        en: 'Planning replaces allocation: the money on your accounts gets a job before it is spent — recurring costs and debts first, then your own expense subjects, budgets and goals. Fill with a tap, cover a subject in the red from one with room, fund the periods ahead and watch the circle fill, keep a plan’s shape as a blueprint and try changes in a sandbox.',
        nl: 'Plannen vervangt allocatie: het geld op je rekeningen krijgt een taak voordat het wordt uitgegeven — eerst vaste lasten en schulden, dan je eigen uitgavenonderwerpen, budgetten en doelen. Vul met één tik, dek een onderwerp in het rood uit een met space, vul de periodes vooruit en zie de cirkel vollopen, bewaar de vorm van een plan als blauwdruk en probeer wijzigingen in een zandbak.',
        tr: 'Planlama, tahsisin yerini aldı: hesaplarındaki para harcanmadan önce bir görev alır — önce düzenli giderler ve borçlar, sonra kendi harcama konuların, bütçelerin ve hedeflerin. Tek dokunuşla doldur, eksiye düşen bir konuyu yeri olandan karşıla, ilerideki dönemleri doldurup çemberin dolmasını izle, bir planın biçimini şablon olarak sakla ve değişiklikleri denemede dene.',
      },
      {
        en: 'Planning took the recurring tab’s place at the bottom; the recurring manager opens from the Recurring block on Home and from Settings → Track.',
        nl: 'Plannen nam onderaan de plek van het tabblad Terugkerend; het beheer van vaste lasten opent via het blok Terugkerend op Start en via Instellingen → Volgen.',
        tr: 'Planlama alttaki düzenli giderler sekmesinin yerini aldı; düzenli giderler yöneticisi Ana sayfadaki Düzenli bloğundan ve Ayarlar → Takip’ten açılır.',
      },
    ],
  },
  {
    version: '5.3.0',
    date: '2026-10-01',
    items: [
      {
        en: 'Signing in on a party’s own page is readable now: the page takes the whole screen on your phone and a tall window on the desktop, the keyboard no longer pushes it around, and your taps keep landing where you put them.',
        nl: 'Inloggen op de pagina van een partij is nu leesbaar: de pagina neemt op je telefoon het hele scherm en op de desktop een hoog venster, het toetsenbord duwt hem niet meer weg en je tikken komen aan waar je ze zet.',
        tr: 'Bir tarafın kendi sayfasında giriş yapmak artık okunaklı: sayfa telefonda tüm ekranı, masaüstünde yüksek bir pencereyi kaplıyor, klavye onu itmiyor ve dokunuşların koyduğun yere ulaşıyor.',
      },
      {
        en: 'While a connection waits you see what it is waiting for: how many are ahead of you in the queue, that a browser is starting up, and the seconds passing.',
        nl: 'Terwijl een koppeling wacht zie je waarop: hoeveel er voor je in de wachtrij staan, dat er een browser opstart, en de seconden die verstrijken.',
        tr: 'Bir bağlantı beklerken neyi beklediğini görürsün: sırada önünde kaç kişi var, bir tarayıcının başladığını ve geçen saniyeleri.',
      },
    ],
  },
  {
    version: '5.2.0',
    date: '2026-10-01',
    items: [
      {
        en: 'A private agent hosted by munni: the parties that only talk to a browser on your own computer can run on a browser munni keeps for you alone. Ask for one under Your own computer; the admin hands you a slot, and giving it back wipes it for the next person.',
        nl: 'Een privé-agent gehost door munni: de partijen die alleen met een browser op je eigen computer praten, kunnen draaien op een browser die munni alleen voor jou bewaart. Vraag er een aan onder Je eigen computer; de beheerder geeft je een plek, en teruggeven wist hem voor de volgende.',
        tr: 'munni’nin barındırdığı özel bir ajan: yalnızca kendi bilgisayarındaki bir tarayıcıyla konuşan taraflar, munni’nin yalnızca senin için tuttuğu bir tarayıcıda çalışabilir. Kendi bilgisayarın altında bir tane iste; yönetici sana bir yer verir, geri verince sıradaki için silinir.',
      },
      {
        en: 'munni’s own browser agents run beside every environment now, so a shop that needs a real browser connects without your computer being on.',
        nl: 'munni’s eigen browser-agents draaien nu naast elke omgeving, dus een winkel die een echte browser nodig heeft koppelt zonder dat je computer aan staat.',
        tr: 'munni’nin kendi tarayıcı ajanları artık her ortamın yanında çalışıyor; gerçek bir tarayıcı isteyen bir mağaza, bilgisayarın açık olmadan bağlanıyor.',
      },
    ],
  },
  {
    version: '5.1.0',
    date: '2026-10-01',
    items: [
      {
        en: 'Payoff planner under Debts: compare Avalanche, Snowball and Tsunami — the last one pays the debt that weighs on you most first — see what an extra amount per month buys you, and when each debt ends.',
        nl: 'Aflosplanner onder Schulden: vergelijk Lawine, Sneeuwbal en Tsunami — die laatste lost eerst de schuld af die het zwaarst op je drukt — zie wat extra per maand je oplevert en wanneer elke schuld eindigt.',
        tr: 'Borçlar altında ödeme planı: Çığ, Kartopu ve Tsunami’yi karşılaştır — sonuncusu seni en çok yoran borcu önce öder — aylık fazlanın ne kazandırdığını ve her borcun ne zaman biteceğini gör.',
      },
      {
        en: 'Connections load again in every environment, and the operator’s connector screens answer.',
        nl: 'Koppelingen laden weer in elke omgeving, en de beheerschermen voor koppelingen antwoorden.',
        tr: 'Bağlantılar her ortamda yeniden yükleniyor ve yöneticinin bağlayıcı ekranları yanıt veriyor.',
      },
    ],
  },
  {
    version: '5.0.0',
    date: '2026-10-01',
    items: [
      {
        en: 'Open banking joins Connections: GoCardless and Enable Banking are parties in the catalogue now. Pick the country and your bank from the list (logos included), give permission on the bank’s own page and land back in munni with the connection made and named. The Connect door on the accounts screen leads there, and the old bank connections sheet in Settings is gone.',
        nl: 'Open banking zit nu in Koppelingen: GoCardless en Enable Banking zijn partijen in de catalogus. Kies het land en je bank uit de lijst (met logo), geef toestemming op de pagina van de bank en land terug in munni met de koppeling gemaakt en benoemd. De Verbinden-deur op het rekeningenscherm leidt erheen, en het oude venster met bankkoppelingen in Instellingen is weg.',
        tr: 'Açık bankacılık artık Bağlantılar’da: GoCardless ve Enable Banking katalogdaki taraflar. Ülkeyi ve bankanı listeden seç (logolarıyla), bankanın kendi sayfasında izin ver ve bağlantı kurulmuş ve adlandırılmış olarak munni’ye geri dön. Hesaplar ekranındaki Bağla kapısı oraya götürür; Ayarlar’daki eski banka bağlantıları penceresi kalktı.',
      },
      {
        en: 'Connections: one place for every party. Connect a shop from the catalogue and sign in the way the party asks — a code, an approval, or its own page streamed to you — then name the connection and pick the spaces it feeds. Your login stays yours: munni keeps only a sealed session key, on your own devices.',
        nl: 'Koppelingen: één plek voor elke partij. Koppel een winkel uit de catalogus en log in zoals de partij het vraagt — een code, een goedkeuring, of de eigen pagina naar je gestreamd — geef de koppeling daarna een naam en kies de spaces die ze vult. Je inloggegevens blijven van jou: munni bewaart alleen een verzegelde sessiesleutel, op je eigen apparaten.',
        tr: 'Bağlantılar: her taraf için tek yer. Katalogdan bir mağaza bağla ve tarafın istediği gibi giriş yap — bir kod, bir onay ya da sana aktarılan kendi sayfası — sonra bağlantıya ad ver ve beslediği alanları seç. Giriş bilgilerin sende kalır: munni yalnızca kendi cihazlarında mühürlü bir oturum anahtarı tutar.',
      },
      {
        en: 'Banks in Connections too: connect ING or ASN through munni’s own platform — ING with the app’s approval, ASN on its own page streamed to you — and the accounts the bank hands over appear under the card, each with an Attach button that lands on the space’s accounts screen with the account already picked. Nothing joins a space by itself.',
        nl: 'Ook banken in Koppelingen: koppel ING of ASN via munni’s eigen platform — ING met goedkeuring in de app, ASN op de eigen pagina naar je gestreamd — en de rekeningen die de bank overhandigt verschijnen onder de kaart, elk met een koppelknop die op het rekeningenscherm van de space landt met de rekening al gekozen. Niets komt vanzelf in een space.',
        tr: 'Bağlantılar’da bankalar da var: ING ya da ASN’yi munni’nin kendi platformu üzerinden bağla — ING uygulama onayıyla, ASN sana aktarılan kendi sayfasında — ve bankanın verdiği hesaplar kartın altında belirir; her birinin, alanın hesaplar ekranına hesap seçili olarak inen bir bağla düğmesi vardır. Hiçbir şey kendiliğinden bir alana katılmaz.',
      },
      {
        en: 'Your own computer: some parties only talk to a browser on your own connection (DigiD, a bank that keeps a signed-in profile). Enrol your computer once with a pasted line and those parties sign in there and sync by themselves — munni tells you on the card when one has a question. Registries (BKR, DUO) join Connections too.',
        nl: 'Je eigen computer: sommige partijen praten alleen met een browser op je eigen verbinding (DigiD, een bank die een ingelogd profiel bijhoudt). Meld je computer één keer aan met een geplakte regel en die partijen loggen daar in en synchroniseren vanzelf — munni zegt het op de kaart als er een vraag is. Ook registers (BKR, DUO) zitten nu in Koppelingen.',
        tr: 'Kendi bilgisayarın: bazı taraflar yalnızca kendi bağlantındaki bir tarayıcıyla konuşur (DigiD, giriş yapılmış profil tutan bir banka). Bilgisayarını yapıştırılan bir satırla bir kez kaydet; o taraflar orada giriş yapar ve kendiliğinden eşitlenir — birinin sorusu olduğunda munni bunu kartta söyler. Kayıt kurumları (BKR, DUO) da Bağlantılar’a katıldı.',
      },
      {
        en: 'Fetched receipts bring their invoices along — open the PDF right from the receipt.',
        nl: 'Opgehaalde bonnen nemen hun facturen mee — open de pdf direct vanuit de bon.',
        tr: 'Getirilen fişler faturalarını da getirir — PDF’i doğrudan fişten aç.',
      },
      {
        en: 'Matches to check: a receipt that fits a transaction you already reviewed asks first instead of attaching behind your back — on the Receipts screen and on the transaction itself.',
        nl: 'Te controleren matches: een bon die past bij een transactie die je al beoordeeld hebt, vraagt het eerst in plaats van zich stiekem vast te hangen — op het bonnenscherm en op de transactie zelf.',
        tr: 'Kontrol edilecek eşleşmeler: zaten incelediğin bir işleme uyan fiş, arkandan bağlanmak yerine önce sorar — Fişler ekranında ve işlemin kendisinde.',
      },
      {
        en: 'The old Shopping connections screen and its in-browser store logins are gone: every party now runs through munni’s connector platform, and the device sync ships the new session keys instead of store tokens.',
        nl: 'Het oude scherm Winkelkoppelingen en de winkellogins in de browser zijn weg: elke partij loopt nu via munni’s connectorplatform, en de apparaatsync verstuurt de nieuwe sessiesleutels in plaats van winkeltokens.',
        tr: 'Eski Alışveriş bağlantıları ekranı ve tarayıcı içi mağaza girişleri kalktı: her taraf artık munni’nin bağlayıcı platformu üzerinden çalışıyor ve cihaz eşitleme mağaza belirteçleri yerine yeni oturum anahtarlarını taşıyor.',
      },
    ],
  },
  {
    version: '4.1.0',
    date: '2026-09-29',
    items: [
      {
        en: 'Signing in on the phone opens a secure browser sheet and comes straight back into the app — no more "open in munni?" question.',
        nl: 'Inloggen op de telefoon opent een beveiligd browservenster en komt meteen terug in de app — geen "openen in munni?"-vraag meer.',
        tr: 'Telefonda giriş yapmak güvenli bir tarayıcı sayfası açar ve doğrudan uygulamaya döner — artık "munni’de açılsın mı?" sorusu yok.',
      },
      {
        en: 'Budgets start on their start date: a monthly budget resets on the day you choose, weekly ones on your week’s first day (a new setting), or together with the space’s own period. Tap a bar in the chart to jump to that period, search every icon or add a picture, and pick a main category even when another budget already holds some of its subs.',
        nl: 'Budgetten beginnen op hun startdatum: een maandbudget reset op de dag die je kiest, weekbudgetten op de eerste dag van je week (een nieuwe instelling), of samen met de periode van de space. Tik op een balk in de grafiek om naar die periode te springen, zoek in alle iconen of voeg een foto toe, en kies een hoofdcategorie ook als een ander budget al enkele subcategorieën heeft.',
        tr: 'Bütçeler başlangıç tarihinde başlar: aylık bütçe seçtiğin günde, haftalık bütçeler haftanın ilk gününde (yeni bir ayar) ya da alanın kendi dönemiyle sıfırlanır. O döneme atlamak için grafikteki çubuğa dokun, tüm simgelerde ara veya bir fotoğraf ekle ve alt kategorilerinin bir kısmı başka bir bütçede olsa bile ana kategoriyi seç.',
      },
      {
        en: 'Categories belong to the space they were made in, "Other" always closes the list, two subs under one main never share an icon, and copying from another space brings a main with its subs in one go.',
        nl: 'Categorieën horen bij de space waarin ze zijn gemaakt, "Overig" sluit altijd de lijst af, twee subcategorieën onder één hoofdcategorie delen nooit een icoon, en kopiëren uit een andere space brengt een hoofdcategorie met haar subcategorieën in één keer mee.',
        tr: 'Kategoriler oluşturuldukları alana aittir, "Diğer" listeyi her zaman kapatır, aynı ana kategori altındaki iki alt kategori asla aynı simgeyi paylaşmaz ve başka bir alandan kopyalama bir ana kategoriyi alt kategorileriyle birlikte getirir.',
      },
      {
        en: 'Recurring detection tells apart several fixed amounts from one provider, forgives a charge that lands a few days late or skips a month, and reads "B.V." and "BV" as the same company. Upcoming rows on Home say how many days are left, and a loan’s due day is asked after its rhythm.',
        nl: 'Herkenning van vaste lasten onderscheidt meerdere vaste bedragen van één aanbieder, vergeeft een afschrijving die een paar dagen later valt of een maand overslaat, en leest "B.V." en "BV" als hetzelfde bedrijf. Aankomende regels op Start zeggen hoeveel dagen er nog zijn, en de vervaldag van een lening wordt na het ritme gevraagd.',
        tr: 'Düzenli ödeme algılama tek bir sağlayıcının birden fazla sabit tutarını ayırt eder, birkaç gün geç gelen ya da bir ay atlayan ödemeyi affeder ve "B.V." ile "BV"yi aynı şirket olarak okur. Ana ekrandaki yaklaşan satırlar kaç gün kaldığını söyler ve bir kredinin vade günü ritminden sonra sorulur.',
      },
      {
        en: 'Review: Confirm stays tappable and tells you what is missing; recurring and event rows appear once a category is chosen, in split parts too; every transaction list selects all with the same row.',
        nl: 'Beoordelen: Bevestigen blijft tikbaar en zegt wat er ontbreekt; regels voor vaste lasten en gebeurtenissen verschijnen zodra een categorie is gekozen, ook in gesplitste delen; elke transactielijst selecteert alles met dezelfde rij.',
        tr: 'İnceleme: Onayla dokunulabilir kalır ve neyin eksik olduğunu söyler; düzenli ödeme ve etkinlik satırları bir kategori seçildiğinde görünür, bölünmüş parçalarda da; her işlem listesi aynı satırla tümünü seçer.',
      },
      {
        en: 'Goals draw from a savings pool: tick which savings accounts feed them, funding never exceeds what is unallocated, and a goal due within three months points you to allocation instead.',
        nl: 'Doelen putten uit een spaarpot: vink aan welke spaarrekeningen ze voeden, toewijzen gaat nooit boven wat nog vrij is, en een doel binnen drie maanden verwijst je naar toewijzing.',
        tr: 'Hedefler bir birikim havuzundan beslenir: hangi birikim hesaplarının besleyeceğini işaretle, fonlama ayrılmamış olanı asla aşmaz ve üç ay içindeki bir hedef seni tahsise yönlendirir.',
      },
      {
        en: 'Invitations are switched on and off on the members page, an event that already has payments offers a quiet "find more", a strip that scrolls sideways now fades at the edge with more, the desktop frame is centred, and Home returns from another tab without a flash.',
        nl: 'Uitnodigingen zet je aan en uit op de ledenpagina, een gebeurtenis met betalingen biedt een rustige "meer zoeken", een zijwaarts scrollende strook vervaagt nu aan de kant met meer, het desktopkader is gecentreerd, en Start komt zonder flits terug van een ander tabblad.',
        tr: 'Davetler üyeler sayfasından açılıp kapatılır, ödemeleri olan bir etkinlik sessiz bir "daha fazla bul" sunar, yana kayan bir şerit artık devamı olan kenarda solar, masaüstü çerçevesi ortalanır ve Ana ekran başka bir sekmeden yanıp sönmeden döner.',
      },
      {
        en: 'Fixes: a sheet closes when you drag it down from a text field, Discard no longer freezes the app, and deleting your account really wipes this device.',
        nl: 'Reparaties: een venster sluit als je het vanaf een tekstveld omlaag sleept, Weggooien bevriest de app niet meer, en je account verwijderen wist dit apparaat echt.',
        tr: 'Düzeltmeler: bir metin alanından aşağı sürüklediğinde sayfa kapanır, Vazgeç artık uygulamayı dondurmaz ve hesabını silmek bu cihazı gerçekten temizler.',
      },
    ],
  },
  {
    version: '4.0.0',
    date: '2026-09-18',
    items: [
      {
        en: 'A fresh start: munni now runs as one app per environment, each with its own sign-in. Sign in again (Google, Apple or your username) — your data starts empty on the new environment, and the app on your phone is a new install from the store\'s testing track.',
        nl: 'Een frisse start: munni draait nu als één app per omgeving, elk met zijn eigen inlog. Log opnieuw in (Google, Apple of je gebruikersnaam) — je gegevens beginnen leeg op de nieuwe omgeving, en de app op je telefoon is een nieuwe installatie via de testversie van de store.',
        tr: 'Temiz bir başlangıç: munni artık her ortam için ayrı bir uygulama olarak çalışıyor, her birinin kendi girişi var. Yeniden giriş yap (Google, Apple veya kullanıcı adın) — verilerin yeni ortamda boş başlar ve telefonundaki uygulama mağazanın test kanalından yeni bir kurulumdur.',
      },
      {
        en: 'Who may open the admin portal is now decided in the setup with one switch per user — no more ids to copy around. Your accounts and bank links must carry their type and start date from the first moment; the app no longer repairs them afterwards.',
        nl: 'Wie het beheerportaal mag openen wordt nu in de setup bepaald met één schakelaar per gebruiker — geen ids meer om te kopiëren. Je rekeningen en bankkoppelingen dragen hun type en startdatum vanaf het eerste moment; de app repareert ze achteraf niet meer.',
        tr: 'Yönetim portalını kimin açabileceği artık kurulumda kullanıcı başına tek bir anahtarla belirlenir — kopyalanacak kimlik yok. Hesapların ve banka bağlantıların tür ve başlangıç tarihini ilk andan itibaren taşır; uygulama artık bunları sonradan onarmaz.',
      },
    ],
  },
  {
    version: '3.0.0',
    date: '2026-09-17',
    items: [
      {
        en: 'The review card grew up: long titles wrap instead of being cut, the split door leads (one story or several?), recurring and event rows appear once a category stands, and the counter-account row shows only where it means something. New: no idea what to call a payment? Filter the category picker BY the account the money went to — your pick then suggests that account. And "apply to similar" starts fresh on every card again.',
        nl: 'De beoordeelkaart is volwassen geworden: lange titels lopen door in plaats van afgekapt te worden, de splitsdeur gaat voorop (één verhaal of meerdere?), terugkerend en gebeurtenis verschijnen zodra er een categorie staat, en de tegenrekening-rij toont alleen waar die iets betekent. Nieuw: geen idee hoe een betaling te noemen? Filter de categoriekiezer OP de rekening waar het geld heen ging — je keuze stelt die rekening dan voor. En "ook toepassen op vergelijkbare" begint weer fris op elke kaart.',
        tr: 'İnceleme kartı olgunlaştı: uzun başlıklar kesilmek yerine alt satıra iner, bölme kapısı önde (tek hikâye mi, birkaç mı?), düzenli gider ve etkinlik satırları bir kategori seçilince belirir ve karşı hesap satırı yalnızca anlamlı olduğu yerde görünür. Yeni: ödemeye ne ad vereceğini bilmiyor musun? Kategori seçiciyi paranın GİTTİĞİ hesaba göre filtrele — seçimin o hesabı önerir. Ve "benzerlere de uygula" her kartta yeniden tam seçili başlar.',
      },
      {
        en: 'Recurring costs got sharper eyes: patterns are found per account (no more twin suggestions from a transfer echo), one merchant charging several steady amounts becomes several suggestions, each card names the account it lives on, and a newly attached charge takes the recurring cost’s category by itself — while staying unreviewed for your confirmation. Upcoming payments say the days left, and the counterparty can be created right from the recurring form.',
        nl: 'Vaste lasten kregen scherpere ogen: patronen worden per rekening gevonden (geen dubbele suggesties meer door een overboekingsecho), één winkel met meerdere vaste bedragen wordt meerdere suggesties, elke kaart noemt de rekening waarop hij leeft, en een net gekoppelde afschrijving neemt zelf de categorie van de vaste last over — maar blijft onbeoordeeld voor jouw bevestiging. Aankomende betalingen tonen de resterende dagen, en de tegenrekening maak je nu direct vanuit het formulier aan.',
        tr: 'Düzenli giderlerin gözleri keskinleşti: desenler hesap başına bulunur (transfer yankısından ikiz öneri yok), birkaç sabit tutar çeken tek satıcı birkaç öneri olur, her kart yaşadığı hesabı söyler ve yeni bağlanan bir çekim düzenli giderin kategorisini kendiliğinden alır — ama onayın için incelenmemiş kalır. Yaklaşan ödemeler kalan günü söyler ve karşı hesap artık formun içinden oluşturulur.',
      },
      {
        en: 'The overview keeps its place: opening a transaction stays inside the overview (on desktop it opens beside the list), your chosen period survives every detour, uncategorized is calm gray everywhere, the period bars read better on wide screens, and linked transfer legs shown separately now sit together as one visual pair.',
        nl: 'Het overzicht houdt zijn plek: een transactie openen blijft binnen het overzicht (op desktop opent die ernaast), je gekozen periode overleeft elk uitstapje, zonder-categorie is overal rustig grijs, de periodebalken lezen beter op brede schermen, en apart getoonde gekoppelde overboekingsbenen staan nu samen als één visueel paar.',
        tr: 'Genel bakış yerini korur: bir işlemi açmak genel bakışın içinde kalır (masaüstünde yanında açılır), seçtiğin dönem her sapmadan sağ çıkar, kategorisiz her yerde sakin gri, dönem çubukları geniş ekranda daha iyi okunur ve ayrı gösterilen bağlantılı transfer bacakları artık tek görsel çift olarak yan yana durur.',
      },
      {
        en: 'Home settles down: returning to the tab shows your data instantly instead of a reload flash, safe to spend follows your display currency like everything else, tapping a new transaction lands on the list already filtered to New, and the redundant see-all on the debts block is gone.',
        nl: 'Het scherm Start komt tot rust: terugkeren naar het tabblad toont je gegevens direct in plaats van een herlaadflits, vrij te besteden volgt je weergavevaluta zoals al het andere, tikken op een nieuwe transactie landt op de lijst al gefilterd op Nieuw, en de overbodige alles-tonen op het schuldenblok is weg.',
        tr: 'Ana ekran duruldu: sekmeye dönünce verilerin yeniden yükleme parlaması yerine anında görünür, harcanabilir tutar diğer her şey gibi görüntü para birimini izler, yeni bir işleme dokununca liste zaten Yeni süzgeciyle açılır ve borç bloğundaki gereksiz tümünü gör kalktı.',
      },
      {
        en: 'Small comforts: the default cash account is the Cash Wallet now — it takes hand-entered transactions and can even be deleted; creating a funding pot no longer asks for a balance; the logo picker keeps one steady size; and scrolling away from the keyboard no longer jolts the screen mid-scroll.',
        nl: 'Klein comfort: de standaard contantrekening is nu de Contante portemonnee — die neemt handmatige transacties aan en kan zelfs verwijderd worden; een potje aanmaken vraagt niet meer om een saldo; de logokiezer houdt één vast formaat; en wegscrollen van het toetsenbord schokt het scherm niet meer midden in de scroll.',
        tr: 'Küçük konforlar: varsayılan nakit hesabı artık Nakit Cüzdanı — elle girilen işlemleri kabul eder ve silinebilir bile; ortak kasa oluştururken bakiye sorulmaz; logo seçici tek sabit boyutta kalır; ve klavyeden kaydırarak uzaklaşmak ekranı kaydırmanın ortasında sarsmaz.',
      },
    ],
  },
  {
    version: '2.27.0',
    date: '2026-08-02',
    items: [
      {
        en: 'Loans became one thing: the account IS the debt. Interest, size, note and payment rhythm live right on the loan account, existing debts fold in by themselves, and paying one off is a milestone (archive), not a delete. Link a payment and the balance moves with it — draws deepen it, unlinking gives it back — while older payments stay out of a freshly typed balance unless you deliberately count them in. After creating a loan, munni searches your whole history for its payments by account number, amount, label and name; and the amount fields do little arithmetic, so 3*250+100 just works.',
        nl: 'Leningen werden één ding: de rekening IS de schuld. Rente, omvang, notitie en aflosritme staan op de leenrekening zelf, bestaande schulden vouwen zichzelf erin, en aflossen is een mijlpaal (archiveren), geen verwijderen. Koppel een aflossing en het saldo beweegt mee — opnames verdiepen het, ontkoppelen geeft het terug — terwijl oudere betalingen buiten een net getypt saldo blijven tenzij je ze bewust meetelt. Na het aanmaken doorzoekt munni je hele geschiedenis op aflossingen via rekeningnummer, bedrag, label en naam; en de bedragvelden rekenen mee, dus 3*250+100 werkt gewoon.',
        tr: 'Krediler tek şey oldu: hesap borcun TA KENDİSİ. Faiz, tutar, not ve ödeme ritmi kredi hesabının üzerinde durur, mevcut borçlar kendiliğinden içine katlanır ve bitirmek bir kilometre taşıdır (arşiv), silme değil. Bir ödemeyi bağla, bakiye onunla oynar — çekimler derinleştirir, bağı kaldırmak geri verir — yeni yazılmış bir bakiyenin öncesindeki ödemelerse sen bilerek saydırmadıkça dışarıda kalır. Kredi oluşturunca munni tüm geçmişini hesap numarası, tutar, etiket ve ada göre ödemeler için tarar; tutar alanları da hesap yapar, 3*250+100 çalışır.',
      },
      {
        en: 'Yearly subscriptions finally get spotted: recurring-cost detection reads your FULL bank history — even charges older than the space’s start date count as pattern evidence while your lists stay clean — and new bank connections ask for up to two years of history where the bank allows it.',
        nl: 'Jaarabonnementen worden eindelijk herkend: detectie van vaste lasten leest je VOLLEDIGE bankgeschiedenis — ook afschrijvingen ouder dan de startdatum van de space tellen als bewijs terwijl je lijsten schoon blijven — en nieuwe bankkoppelingen vragen tot twee jaar geschiedenis waar de bank het toestaat.',
        tr: 'Yıllık abonelikler sonunda yakalanıyor: düzenli gider tespiti TÜM banka geçmişini okur — alanın başlangıç tarihinden eski çekimler bile desen kanıtı sayılır, listelerin temiz kalır — ve yeni banka bağlantıları, banka izin verdiği ölçüde iki yıla kadar geçmiş ister.',
      },
      {
        en: 'The big number on Home is your choice now, per space: net worth, total cash, safe to spend, or hand-picked accounts — unfold the band to switch and to give each account a say in the sum.',
        nl: 'Het grote getal op Start is nu jouw keuze, per space: vermogen, totaal contant, vrij te besteden of gekozen rekeningen — klap de balk uit om te wisselen en elke rekening zeggenschap in de som te geven.',
        tr: 'Ana ekrandaki büyük sayı artık senin seçimin, alan başına: net varlık, toplam nakit, harcanabilir veya seçilen hesaplar — bandı aç, değiştir ve her hesaba toplamda söz hakkı ver.',
      },
      {
        en: 'Sheets protect your work: an accidental swipe or tap outside a form with unsaved edits asks "Discard changes?" first, lists inside sheets scroll when they can and drag the sheet when they can’t, and the color wheel is properly draggable in every direction.',
        nl: 'Panelen beschermen je werk: een onbedoelde veeg of tik buiten een formulier met niet-opgeslagen wijzigingen vraagt eerst "Wijzigingen weggooien?", lijsten in panelen scrollen als het kan en slepen het paneel als het niet kan, en het kleurenwiel is in elke richting netjes sleepbaar.',
        tr: 'Paneller emeğini korur: kaydedilmemiş düzenlemeleri olan bir formun dışına yanlışlıkla kaydırma ya da dokunma önce "Değişiklikler silinsin mi?" diye sorar, panellerdeki listeler kayabiliyorken kayar, kayamıyorken paneli sürükler ve renk tekerleği her yönde düzgünce sürüklenir.',
      },
      {
        en: 'Accounts got clearer everywhere: the space’s account rows open an info sheet with the full story (source, IBAN, start date, last sync), the transfer counterparty picker has ONE Create door that includes bank connect and in-place imports, imports show progress and readable previews, the start date is truly honored by imports, and money for a shared bank account is simply a transfer marked "To/From shared account".',
        nl: 'Rekeningen werden overal duidelijker: de rijen van een space openen een infopaneel met het hele verhaal (bron, IBAN, startdatum, laatste synchronisatie), de tegenpartij-kiezer heeft ÉÉN Aanmaken-deur inclusief bankkoppeling en importeren ter plekke, imports tonen voortgang en leesbare voorbeelden, de startdatum wordt door imports echt gerespecteerd, en geld voor een gedeelde rekening is gewoon een overboeking "Naar/Van gedeelde rekening".',
        tr: 'Hesaplar her yerde netleşti: alanın hesap satırları tüm hikâyeyi anlatan bir bilgi paneli açar (kaynak, IBAN, başlangıç tarihi, son eşitleme), transfer karşı taraf seçicisinde banka bağlama ve yerinde içe aktarmayı da içeren TEK Oluştur kapısı var, içe aktarmalar ilerleme ve okunur önizleme gösterir, başlangıç tarihine içe aktarmalar gerçekten uyar ve ortak hesaba giden para "Ortak hesaba/hesaptan" işaretli sıradan bir transferdir.',
      },
      {
        en: 'Mina’s tour is sturdier: lesson sheets can’t be swiped away mid-lesson (nested pickers still close), the create buttons wear a gentle glow while you stay free to edit, the delete lesson works to the end, and her pages are one calm centered column on desktop too. Recurring costs can wear your own uploaded image, and the login language picker is a proper bottom sheet.',
        nl: 'Mina’s rondleiding is steviger: lespanelen kun je niet midden in een les wegvegen (geneste kiezers sluiten gewoon), de aanmaakknoppen dragen een zachte gloed terwijl jij vrij blijft bewerken, de verwijderles werkt tot het einde, en haar pagina’s zijn ook op desktop één rustige gecentreerde kolom. Vaste lasten kunnen je eigen geüploade afbeelding dragen, en de taalkiezer bij het inloggen is een echt onderpaneel.',
        tr: 'Mina’nın turu daha sağlam: ders panelleri dersin ortasında kaydırılıp atılamaz (iç içe seçiciler yine kapanır), oluştur düğmeleri sen düzenlemekte özgürken yumuşak bir ışıltı taşır, silme dersi sonuna dek çalışır ve sayfaları masaüstünde de tek sakin ortalanmış sütun. Düzenli giderler kendi yüklediğin görseli taşıyabilir ve girişteki dil seçici gerçek bir alt panel.',
      },
    ],
  },
  {
    version: '2.26.0',
    date: '2026-07-28',
    items: [
      {
        en: 'Debts, rebuilt around the truth: every debt is backed by a loan account (create one on the spot, named after the debt), transfers to that account ARE the payments, and the payoff projection follows real money instead of hand-typed numbers. A recurring cost that pays something off can hand itself over to debt creation — Mina explains the difference — and munni nudges weekly until the interest rate is filled in, where 0% counts as an answer.',
        nl: 'Schulden, herbouwd rond de waarheid: elke schuld heeft een leenrekening (maak er ter plekke één, vernoemd naar de schuld), overboekingen naar die rekening ZIJN de aflossingen, en de aflosprognose volgt echt geld in plaats van getypte getallen. Een vaste last die iets aflost kan zichzelf overdragen aan schuld-aanmaak — Mina legt het verschil uit — en munni herinnert je wekelijks tot de rente is ingevuld, waarbij 0% als antwoord telt.',
        tr: 'Borçlar gerçeğin etrafında yeniden kuruldu: her borcun bir kredi hesabı var (anında oluştur, borcun adıyla), o hesaba yapılan transferler ödemelerin TA KENDİSİ ve bitiş projeksiyonu elle yazılmış sayılar yerine gerçek parayı izliyor. Bir şeyi ödeyen düzenli gider kendini borç oluşturmaya devredebilir — Mina farkı açıklar — ve munni faiz oranı doldurulana dek her hafta hatırlatır; %0 da bir cevaptır.',
      },
      {
        en: 'Recurring costs own a category now: pick it once and every linked transaction files under it automatically — change it later and they all follow. A linked transaction only offers that category or Expected reimbursement, so a shared subscription still settles honestly.',
        nl: 'Vaste lasten hebben nu een eigen categorie: kies hem één keer en elke gekoppelde transactie wordt er automatisch onder gearchiveerd — wijzig hem later en alles volgt. Een gekoppelde transactie biedt alleen die categorie of Verwachte terugbetaling, zodat een gedeeld abonnement eerlijk blijft.',
        tr: 'Düzenli giderlerin artık kendi kategorisi var: bir kez seç, bağlı her işlem otomatik oraya dosyalanır — sonra değiştir, hepsi izler. Bağlı bir işlem yalnızca o kategoriyi veya Beklenen geri ödemeyi sunar; paylaşılan bir abonelik yine dürüstçe kapanır.',
      },
      {
        en: 'The accounts overview finally says where everything lives: bank connections and imports first (global), then each space with its own manual accounts. A transfer can create its counterparty on the spot — quick manual, or the full setup with bank connect and import — and in a shared space, connecting a bank asks a conscious yes before members can see it.',
        nl: 'Het rekeningenoverzicht zegt eindelijk waar alles leeft: bankkoppelingen en imports eerst (globaal), daarna elke space met zijn eigen handmatige rekeningen. Een overboeking kan haar tegenpartij ter plekke aanmaken — snel handmatig, of de volledige setup met bankkoppeling en import — en in een gedeelde space vraagt een bankkoppeling eerst een bewuste ja voordat leden meekijken.',
        tr: 'Hesap genel görünümü sonunda her şeyin nerede yaşadığını söylüyor: önce banka bağlantıları ve içe aktarımlar (genel), sonra her alan kendi manuel hesaplarıyla. Bir transfer karşı tarafını anında oluşturabilir — hızlı manuel ya da banka bağlama ve içe aktarmayla tam kurulum — ve paylaşılan bir alanda banka bağlamak, üyeler görmeden önce bilinçli bir evet ister.',
      },
      {
        en: 'Mina’s tour flows like it should: the dimmed focus is a rounded spotlight that snaps to the target, switching lessons complete on the switch itself, the clean-up step hops back before deleting (the active space can’t delete itself), skipping asks on a full screen, and a run killed mid-onboarding stays quiet until onboarding is done.',
        nl: 'Mina’s rondleiding loopt zoals het hoort: de gedimde focus is een afgeronde spotlight die naar het doel springt, wissellessen ronden af op de wissel zelf, de opruimstap wipt eerst terug voor het verwijderen (de actieve space kan zichzelf niet verwijderen), overslaan vraagt het op een volledig scherm, en een run die midden in de onboarding werd afgebroken blijft stil tot de onboarding klaar is.',
        tr: 'Mina’nın turu olması gerektiği gibi akıyor: karartılmış odak hedefe anında oturan yuvarlatılmış bir spot, geçiş dersleri geçişin kendisiyle tamamlanıyor, temizlik adımı silmeden önce geri dönüyor (aktif alan kendini silemez), atlama tam ekranda soruyor ve onboarding ortasında kapatılan bir tur onboarding bitene dek sessiz kalıyor.',
      },
      {
        en: 'Signing in on iPhone got honest: if the connection screen can’t get through for 20 seconds it shows the real reason and a Diagnose button whose report you can copy straight to support — it already found its first real bug.',
        nl: 'Inloggen op de iPhone werd eerlijk: komt het verbindingsscherm er 20 seconden niet doorheen, dan toont het de echte reden en een Diagnose-knop waarvan je het rapport zo naar support kopieert — hij vond zijn eerste echte bug al.',
        tr: 'iPhone’da oturum açmak dürüstleşti: bağlantı ekranı 20 saniye boyunca geçemezse gerçek nedeni ve raporunu doğrudan desteğe kopyalayabileceğin bir Tanıla düğmesi gösterir — ilk gerçek hatasını çoktan buldu.',
      },
    ],
  },
  {
    version: '2.25.0',
    date: '2026-07-28',
    items: [
      {
        en: 'Sheets got a new engine: typing in any bottom sheet no longer cancels itself, dragging follows your finger faithfully on every platform, and on iOS sheets finally open to their full height. A closing sheet also stops swallowing taps on its way out.',
        nl: 'Panelen kregen een nieuwe motor: typen in een paneel breekt zichzelf niet meer af, slepen volgt je vinger trouw op elk platform, en op iOS openen panelen eindelijk op volle hoogte. Een sluitend paneel slikt onderweg ook geen tikken meer in.',
        tr: 'Paneller yeni bir motor kazandı: bir panelde yazmak artık kendini iptal etmiyor, sürükleme her platformda parmağını sadakatle izliyor ve iOS’ta paneller sonunda tam yüksekliğe açılıyor. Kapanan bir panel de çıkarken dokunuşları yutmuyor.',
      },
      {
        en: 'iOS, steadied: what you type is never overwritten by a background sync anymore (recurring form, bulk checkboxes), the keyboard makes one clean move instead of two, taps between fields register immediately, and reordering rows in customize glides — the dropped row now settles softly into its place.',
        nl: 'iOS gestabiliseerd: wat je typt wordt niet meer overschreven door een synchronisatie op de achtergrond (vaste-lastenformulier, bulkvinkjes), het toetsenbord maakt één vloeiende beweging in plaats van twee, tikken tussen velden registreren direct, en rijen herschikken in aanpassen glijdt — de losgelaten rij nestelt zich nu zacht op zijn plek.',
        tr: 'iOS sağlamlaştı: yazdıkların artık arka plandaki eşitlemeyle silinmiyor (düzenli gider formu, toplu onay kutuları), klavye iki yerine tek temiz hamle yapıyor, alanlar arası dokunuşlar anında kaydoluyor ve özelleştirmede satırları yeniden sıralamak akıyor — bırakılan satır yerine yumuşakça oturuyor.',
      },
      {
        en: 'Linking a reimbursement has its own screen now: search by name or amount with highlighting, and a "Suggested" section spots the likely match from timing, wording (Tikkie, betaalverzoek…), bookkeeping and size. The prefilled amount follows what the transactions themselves earmark as reimbursement.',
        nl: 'Een terugbetaling koppelen heeft nu een eigen scherm: zoek op naam of bedrag met markering, en een sectie "Voorgesteld" herkent de waarschijnlijke match aan timing, omschrijving (Tikkie, betaalverzoek…), boekhouding en omvang. Het vooringevulde bedrag volgt wat de transacties zelf als terugbetaling oormerken.',
        tr: 'Geri ödeme bağlamanın artık kendi ekranı var: ada veya tutara göre vurgulamalı arama yap; "Önerilen" bölümü zamanlama, açıklama (Tikkie, betaalverzoek…), kayıt ve tutara bakarak olası eşleşmeyi bulur. Önceden doldurulan tutar, işlemlerin geri ödeme olarak ayırdığını izler.',
      },
      {
        en: 'Review is stricter where it matters: bulk apply only offers transactions the decision actually fits (a received reimbursement can never land on money you paid), types always follow the sign of each transaction — and old mistyped rows heal themselves. The counterparty row now appears only when Transfer is picked.',
        nl: 'Beoordelen is strenger waar het telt: bulk toepassen biedt alleen transacties waar de beslissing echt bij past (een ontvangen terugbetaling kan nooit op betaald geld landen), typen volgen altijd het teken van elke transactie — en oude verkeerd getypeerde regels herstellen zichzelf. De tegenpartijregel verschijnt nu alleen wanneer Overboeking is gekozen.',
        tr: 'İnceleme önemli yerde daha katı: toplu uygulama yalnızca kararın gerçekten uyduğu işlemleri sunar (alınan geri ödeme ödediğin paraya asla inemez), türler her işlemin işaretini izler — ve eski yanlış türlenmiş satırlar kendini onarır. Karşı taraf satırı artık yalnızca Transfer seçilince görünür.',
      },
      {
        en: 'The Mina tour flows better (she scrolls hidden buttons into view, explains why a second space exists, and space-switching completes on the switch itself), the guided cards stay on screen, her pictures respect the notch — and munni now guards its own data: a malformed write is refused and reported before it can ever land.',
        nl: 'De Mina-rondleiding loopt soepeler (ze scrolt verborgen knoppen in beeld, legt uit waarom een tweede space bestaat, en space-wissels ronden af op de wissel zelf), de begeleidende kaarten blijven op het scherm, haar afbeeldingen respecteren de notch — en munni bewaakt nu zijn eigen gegevens: een misvormde schrijfactie wordt geweigerd en gemeld voor die ooit kan landen.',
        tr: 'Mina turu daha akıcı (gizli düğmeleri görünüme kaydırıyor, ikinci alanın nedenini açıklıyor ve alan geçişi geçişin kendisiyle tamamlanıyor), rehber kartlar ekranda kalıyor, görselleri çentiğe saygılı — ve munni artık kendi verisini koruyor: bozuk bir yazma işlemi daha inmeden reddedilip raporlanıyor.',
      },
    ],
  },
  {
    version: '2.24.0',
    date: '2026-07-25',
    items: [
      {
        en: 'Reimbursements, rebuilt: mark what you expect back on a transaction and munni tracks it until the money actually lands — the new "Reimbursed" category is applied for you (it left the pickers), settled and open amounts show side by side, budgets and the overview count the real gross with the paid-back part sliced out honestly, and a new filter surfaces everything still waiting to be paid back.',
        nl: 'Terugbetalingen, herbouwd: markeer wat je terugverwacht op een transactie en munni volgt het tot het geld echt binnen is — de nieuwe categorie "Terugbetaald" wordt voor je toegepast (ze verdween uit de kiezers), afgehandelde en openstaande bedragen staan naast elkaar, budgetten en het overzicht tellen het echte bruto met het terugbetaalde deel eerlijk uitgesneden, en een nieuw filter toont alles wat nog wacht op terugbetaling.',
        tr: 'Geri ödemeler yeniden kuruldu: bir işlemde geri beklediğini işaretle, munni parayı gerçekten gelene kadar izler — yeni "Geri ödendi" kategorisi senin yerine uygulanır (seçicilerden çıktı), kapanan ve açık tutarlar yan yana görünür, bütçeler ve genel bakış geri ödenen kısmı dürüstçe ayırarak gerçek brütü sayar ve yeni bir filtre hâlâ geri ödeme bekleyen her şeyi öne çıkarır.',
      },
      {
        en: 'A guided welcome: new identities get a walkthrough that sets up the real thing — meet your space, create your first account and transaction with your own hands, see why a second space starts empty. It resumes where your data says you left off, and skipping asks exactly once whether you are sure.',
        nl: 'Een begeleide start: nieuwe gebruikers krijgen een rondleiding die het echte werk opzet — maak kennis met je space, maak je eerste rekening en transactie met eigen handen, en zie waarom een tweede space leeg begint. Ze gaat verder waar je gegevens zeggen dat je gebleven was, en overslaan vraagt precies één keer of je het zeker weet.',
        tr: 'Rehberli bir karşılama: yeni kimlikler gerçeğini kuran bir tur alır — alanınla tanış, ilk hesabını ve işlemini kendi ellerinle oluştur, ikinci bir alanın neden boş başladığını gör. Verilerin nerede kaldığını söylüyorsa oradan devam eder ve atlamak tam bir kez emin olup olmadığını sorar.',
      },
      {
        en: 'When a bank connection meets your statement uploads, the connection is the truth: munni offers a reconcile pass that matches uploaded rows to the bank\'s own, migrates your edits (with a per-match opt-out), and shows every mismatch before anything is deleted — history outside the connection\'s window always survives. Statement uploads are also listed as batches now: who uploaded what, and one tap takes a bad upload back out.',
        nl: 'Wanneer een bankkoppeling je afschrift-uploads tegenkomt, is de koppeling de waarheid: munni biedt een afstemronde die geüploade regels aan die van de bank koppelt, je bewerkingen meeneemt (met per match een uitzetknop) en elke afwijking toont vóór er iets wordt verwijderd — geschiedenis buiten het venster van de koppeling blijft altijd staan. Afschrift-uploads staan nu ook als batches in de lijst: wie wat uploadde, en één tik haalt een verkeerde upload er weer uit.',
        tr: 'Bir banka bağlantısı ekstre yüklemelerinle karşılaştığında doğru olan bağlantıdır: munni yüklenen satırları bankanınkilerle eşleştiren, düzenlemelerini taşıyan (eşleşme başına vazgeçme seçeneğiyle) ve hiçbir şey silinmeden önce her uyumsuzluğu gösteren bir mutabakat turu önerir — bağlantının penceresi dışındaki geçmiş her zaman korunur. Ekstre yüklemeleri artık partiler hâlinde de listelenir: kim neyi yükledi ve tek dokunuş kötü bir yüklemeyi geri alır.',
      },
      {
        en: 'You can see your signed-in devices now: name them, and sign one out remotely — it wipes itself the next time it talks to the server. The app and server also check they still understand each other after updates, so instead of a vague "offline" you get the honest reason: update the app, or the servers are being updated.',
        nl: 'Je ziet nu je ingelogde apparaten: geef ze een naam en meld er één op afstand af — het wist zichzelf zodra het weer met de server praat. De app en server controleren na updates ook of ze elkaar nog verstaan, dus in plaats van een vaag "offline" krijg je de eerlijke reden: werk de app bij, of de servers worden bijgewerkt.',
        tr: 'Artık oturum açmış cihazlarını görebilirsin: onlara ad ver ve birini uzaktan çıkış yaptır — sunucuyla bir sonraki konuşmasında kendini siler. Uygulama ve sunucu, güncellemelerden sonra birbirlerini hâlâ anladıklarını da denetler; belirsiz bir "çevrimdışı" yerine dürüst nedeni görürsün: uygulamayı güncelle ya da sunucular güncelleniyor.',
      },
      {
        en: 'Imports and sheets, steadied: the rare "200 transactions imported, then everything disappeared" is fixed at the root (a double-tapped Import raced itself — the button now waits, and the server forgives), PayPal CSV exports import too, the notes field scrolls into view when the keyboard opens and the tab bar steps aside, a sheet you are dragging can no longer be stolen by the content under your finger, and the Home and transaction-detail customize sheets got icons and the same drag handle as categories.',
        nl: 'Imports en panelen, gestabiliseerd: het zeldzame "200 transacties geïmporteerd en toen verdween alles" is bij de wortel opgelost (een dubbel getikte Importeren racete tegen zichzelf — de knop wacht nu, en de server vergeeft), PayPal-CSV-exports importeren ook, het notitieveld scrolt in beeld wanneer het toetsenbord opent en de tabbalk stapt opzij, een paneel dat je sleept kan niet langer worden gekaapt door de inhoud onder je vinger, en de aanpas-panelen van Start en transactiedetails kregen iconen en dezelfde sleepgreep als categorieën.',
        tr: 'İçe aktarma ve paneller sağlamlaştı: nadir görülen "200 işlem içe aktarıldı, sonra her şey kayboldu" kökünden düzeltildi (çift dokunulan İçe aktar kendisiyle yarışıyordu — düğme artık bekliyor, sunucu affediyor), PayPal CSV dışa aktarımları da içe aktarılıyor, klavye açılınca not alanı görünüme kayıyor ve sekme çubuğu kenara çekiliyor, sürüklediğin bir panel artık parmağının altındaki içerik tarafından çalınamıyor ve Ana sayfa ile işlem detayının özelleştirme panelleri simgeler ve kategorilerdekiyle aynı sürükleme tutamacını kazandı.',
      },
    ],
  },
  {
    version: '2.23.0',
    date: '2026-07-24',
    items: [
      {
        en: 'Quicker links, honest amounts: creating a recurring cost or event from review — and now also from a transaction’s detail — prefills the form from the transaction and reliably attaches the new item to it in one go. A recurring cost’s amount is now truly yours: munni never changes it behind your back, it only spots price changes and offers a one-tap “Update to …”. Statement imports accept several files at once, and go-offline plus account deletion moved to the bottom of your profile.',
        nl: 'Snellere koppelingen, eerlijke bedragen: een vaste last of gebeurtenis aanmaken vanuit beoordelen — en nu ook vanuit de transactiedetails — vult het formulier vooraf in vanuit de transactie en koppelt het nieuwe item betrouwbaar in één keer. Het bedrag van een vaste last is nu echt van jou: munni wijzigt het nooit stiekem, het signaleert alleen prijswijzigingen en biedt één tik “Bijwerken naar …”. Afschrift-imports accepteren meerdere bestanden tegelijk, en offline gaan plus accountverwijdering verhuisden naar de onderkant van je profiel.',
        tr: 'Daha hızlı bağlantılar, dürüst tutarlar: incelemeden — ve artık işlem detayından da — düzenli gider veya etkinlik oluşturmak formu işlemden doldurur ve yeni öğeyi tek seferde güvenilir şekilde bağlar. Düzenli giderin tutarı artık gerçekten senin: munni onu asla gizlice değiştirmez, yalnızca fiyat değişimlerini yakalar ve tek dokunuş “… olarak güncelle” önerir. Ekstre içe aktarımı aynı anda birden çok dosya kabul eder; çevrimdışına geçme ve hesap silme profilinin altına taşındı.',
      },
    ],
  },
  {
    version: '2.22.0',
    date: '2026-07-22',
    items: [
      {
        en: 'Read everything in your currency: pick a display currency on your profile and every list, balance and total renders in it, marked ≈ — your data keeps its original currency, transactions convert at their own day’s official ECB rate, and the balance band finally sums mixed-currency accounts honestly. Offline profiles set their own rates. The space’s own currency is now called the ledger currency: the stable unit budgets and totals are anchored in.',
        nl: 'Lees alles in jouw valuta: kies een weergavevaluta op je profiel en elke lijst, elk saldo en elk totaal wordt erin getoond, gemarkeerd met ≈ — je gegevens behouden hun oorspronkelijke valuta, transacties rekenen om tegen de officiële ECB-koers van hun eigen dag, en de saldobalk telt rekeningen met verschillende valuta eindelijk eerlijk op. Offlineprofielen stellen hun eigen koersen in. De valuta van de space heet nu de grootboekvaluta: de vaste eenheid waarin budgetten en totalen verankerd zijn.',
        tr: 'Her şeyi kendi para biriminde oku: profilinde bir görüntüleme para birimi seç; her liste, bakiye ve toplam ≈ işaretiyle onda gösterilir — verilerin orijinal para biriminde kalır, işlemler kendi gününün resmî ECB kuruyla çevrilir ve bakiye bandı farklı para birimli hesapları nihayet dürüstçe toplar. Çevrimdışı profiller kendi kurlarını belirler. Alanın para birimi artık defter para birimi: bütçelerin ve toplamların bağlandığı sabit birim.',
      },
      {
        en: 'Take your account offline: a new "Go offline" option under Global settings converts your online account into a device-only offline profile — every space, transaction and budget stays exactly where it is, bank-linked accounts become manual accounts you keep by hand, and per shared space you choose whether to keep a snapshot. Your server data can be erased in the same step. One honest consent screen shows all of it before anything happens.',
        nl: 'Neem je account offline: een nieuwe optie "Offline gaan" onder Algemene instellingen zet je online-account om in een offlineprofiel dat alleen op dit apparaat leeft — elke space, transactie en elk budget blijft precies waar het is, bankgekoppelde rekeningen worden handmatige rekeningen die je zelf bijhoudt, en per gedeelde space kies je of je een momentopname bewaart. Je servergegevens kunnen in dezelfde stap gewist worden. Eén eerlijk toestemmingsscherm toont alles voordat er iets gebeurt.',
        tr: 'Hesabını çevrimdışına taşı: Genel ayarlar altındaki yeni "Çevrimdışına geç" seçeneği çevrimiçi hesabını yalnızca bu cihazda yaşayan bir çevrimdışı profile dönüştürür — her alan, işlem ve bütçe olduğu yerde kalır, bankaya bağlı hesaplar elle tuttuğun manuel hesaplara dönüşür ve paylaşılan her alan için anlık görüntü tutup tutmayacağını seçersin. Sunucu verilerin aynı adımda silinebilir. Tek bir dürüst onay ekranı, bir şey olmadan önce hepsini gösterir.',
      },
      {
        en: 'The currency lens, everywhere: budgets, goals, the overview, trends, debts, events, envelopes, recurring costs and every Home block now render in your display currency (marked ≈) — budget and goal progress still computes in the ledger currency, so a bar never moves because an exchange rate did. Switch or clear the lens right from the balance band’s fold-out. And a freshly connected bank account that isn’t visible in any space yet now offers a one-tap attach to your active space.',
        nl: 'De valutalens, overal: budgetten, doelen, het overzicht, trends, schulden, gebeurtenissen, enveloppen, vaste lasten en elk Start-blok tonen nu je weergavevaluta (gemarkeerd met ≈) — budget- en doelvoortgang rekent nog steeds in de grootboekvaluta, dus een balk beweegt nooit omdat een wisselkoers bewoog. Wissel of wis de lens direct vanuit de uitklap van de saldobalk. En een net verbonden bankrekening die nog in geen enkele space zichtbaar is, biedt nu één tik om aan je actieve space te koppelen.',
        tr: 'Para birimi merceği her yerde: bütçeler, hedefler, genel bakış, eğilimler, borçlar, etkinlikler, zarflar, düzenli giderler ve her Ana sayfa bloğu artık görüntüleme para biriminde gösteriliyor (≈ ile işaretli) — bütçe ve hedef ilerlemesi hâlâ defter para biriminde hesaplanır, yani bir çubuk kur oynadı diye asla oynamaz. Merceği bakiye bandının açılır kısmından değiştir veya temizle. Ayrıca henüz hiçbir alanda görünmeyen yeni bağlanmış bir banka hesabı, aktif alanına tek dokunuşla eklenmeyi öneriyor.',
      },
      {
        en: 'Encrypted by default: new installs of the app store everything in an encrypted database from day one, and the setting now proves it — it names the encryption engine version reported by the database itself, and a one-tap check writes and reads a probe through the encrypted store.',
        nl: 'Standaard versleuteld: nieuwe installaties van de app bewaren alles vanaf dag één in een versleutelde database, en de instelling bewijst het nu ook — ze toont de versie van de versleutelingsengine zoals de database die zelf rapporteert, en één tik schrijft en leest een proefrij door de versleutelde opslag.',
        tr: 'Varsayılan olarak şifreli: uygulamanın yeni kurulumları her şeyi ilk günden şifreli bir veritabanında saklıyor ve ayar bunu artık kanıtlıyor — veritabanının kendisinin bildirdiği şifreleme motoru sürümünü gösteriyor ve tek dokunuş şifreli depo üzerinden bir deneme satırı yazıp okuyor.',
      },
      {
        en: 'Settings, untangled: the Settings tab now opens with your space — one card that leads to its name, image and color — while your profile lives under Global settings where it belongs. The budget period, currency and default history start became their own settings with their current value visible at a glance, and the new period screen explains the money rhythm it sets, with its own tutorial behind the ?.',
        nl: 'Instellingen, ontward: het tabblad Instellingen opent nu met je space — één kaart die naar zijn naam, afbeelding en kleur leidt — terwijl je profiel onder Algemene instellingen woont, waar het hoort. De budgetperiode, valuta en standaard historiestart werden eigen instellingen met hun huidige waarde in één oogopslag zichtbaar, en het nieuwe periodescherm legt het geldritme uit dat het bepaalt, met een eigen tutorial achter het vraagteken.',
        tr: 'Ayarlar çözüldü: Ayarlar sekmesi artık alanınla açılıyor — adına, görseline ve rengine götüren tek bir kart — profilin ise ait olduğu yerde, Genel ayarlar altında. Bütçe dönemi, para birimi ve varsayılan geçmiş başlangıcı, mevcut değeri bir bakışta görünen ayrı ayarlar oldu; yeni dönem ekranı belirlediği para ritmini açıklıyor ve soru işaretinin arkasında kendi eğitimi var.',
      },
      {
        en: 'ING, fully supported: import your ING CSV exports — current account, savings and credit card, transactions and balance history, Dutch or English — and munni recognizes accounts, dedupes overlapping files and keeps balances current. The import button now asks which format you have and tells you exactly how to export it. Adding a manual transaction uses the same category editor as review, offline profiles can be deleted (with everything they own), and stacked sheets got layered heights with smoother animations.',
        nl: 'ING, volledig ondersteund: importeer je ING-CSV-exports — betaalrekening, spaarrekening en creditcard, transacties én saldohistorie, Nederlands of Engels — en munni herkent rekeningen, ontdubbelt overlappende bestanden en houdt saldi actueel. De importknop vraagt nu welk formaat je hebt en vertelt precies hoe je het exporteert. Een handmatige transactie toevoegen gebruikt dezelfde categoriebewerker als beoordelen, offlineprofielen zijn te verwijderen (met alles wat erbij hoort), en gestapelde panelen kregen gelaagde hoogtes met soepelere animaties.',
        tr: 'ING tam desteklendi: ING CSV dışa aktarımlarını içe aktar — vadesiz, tasarruf ve kredi kartı; işlemler ve bakiye geçmişi; Hollandaca veya İngilizce — munni hesapları tanır, çakışan dosyaları ayıklar ve bakiyeleri güncel tutar. İçe aktarma düğmesi artık hangi formatın olduğunu soruyor ve tam olarak nasıl dışa aktaracağını söylüyor. Manuel işlem ekleme, incelemedekiyle aynı kategori düzenleyicisini kullanıyor; çevrimdışı profiller (sahip oldukları her şeyle) silinebiliyor ve üst üste sayfalar katmanlı yükseklikler ile daha akıcı animasyonlar kazandı.',
      },
      {
        en: 'Review, sharpened: the category editor opens on the actual current category (no more Uncategorized surprise), rows can be removed again, bulk-apply counts leave out skipped cards, and each category shows its main group alongside. Dragging is back for categories too — pull a custom subcategory onto another group to move it — and stacked bottom sheets now visibly layer instead of hiding behind a thin bar.',
        nl: 'Beoordelen, aangescherpt: de categoriebewerker opent op de echte huidige categorie (geen Ongecategoriseerd-verrassing meer), rijen zijn weer te verwijderen, bulk-toepassen telt overgeslagen kaarten niet mee, en elke categorie toont haar hoofdgroep ernaast. Slepen is terug voor categorieën — trek een eigen subcategorie naar een andere groep om haar te verplaatsen — en gestapelde panelen tonen nu zichtbaar hun lagen in plaats van achter een dun balkje te schuilen.',
        tr: 'İnceleme keskinleşti: kategori düzenleyici gerçek mevcut kategoriyle açılıyor (Kategorisiz sürprizi yok), satırlar yeniden silinebiliyor, toplu uygulama atlanan kartları saymıyor ve her kategori yanında ana grubunu gösteriyor. Kategorilerde sürükleme geri döndü — özel bir alt kategoriyi başka bir gruba çekerek taşı — ve üst üste açılan sayfalar ince bir çubuğun ardına saklanmak yerine katmanlarını görünür şekilde gösteriyor.',
      },
      {
        en: 'One way to add an account, everywhere: a single chooser now asks what you mean — connect a bank, import a statement, or add a manual account — and says where the result will live. It opens from the accounts screens and straight from the empty transactions list, and language and country pickers got real flags. Signed-in newcomers also get their country suggested automatically during setup.',
        nl: 'Eén manier om een rekening toe te voegen, overal: één keuzevenster vraagt nu wat je bedoelt — bank verbinden, afschrift importeren of handmatige rekening toevoegen — en vertelt waar het resultaat komt te leven. Het opent vanuit de rekeningschermen en direct vanuit de lege transactielijst, en taal- en landkiezers kregen echte vlaggen. Nieuwe ingelogde gebruikers krijgen hun land tijdens de installatie ook automatisch voorgesteld.',
        tr: 'Hesap eklemenin tek yolu, her yerde: tek bir seçici artık ne istediğini soruyor — banka bağla, ekstre aktar veya manuel hesap ekle — ve sonucun nerede yaşayacağını söylüyor. Hesap ekranlarından ve boş işlem listesinden doğrudan açılıyor; dil ve ülke seçiciler gerçek bayraklar kazandı. Yeni kayıt olan kullanıcılara kurulumda ülkeleri otomatik öneriliyor.',
      },
      {
        en: 'A fresh start, properly: one first-run setup for online and offline users — pick an avatar (or upload a photo), tell us how to call you and where you use munni (it sharpens category suggestions), keep or change your language, and set the app lock — with the tab bar out of the way. The bank step left onboarding; a guided tutorial takes that over.',
        nl: 'Een frisse start, maar dan goed: één eerste-keer-instelling voor online en offline gebruikers — kies een avatar (of upload een foto), vertel hoe we je mogen noemen en waar je munni gebruikt (dat scherpt categoriesuggesties aan), behoud of wijzig je taal en stel de app-vergrendeling in — met de tabbalk uit beeld. De bankstap verliet de onboarding; een begeleide tutorial neemt dat over.',
        tr: 'Taze bir başlangıç, hakkıyla: çevrimiçi ve çevrimdışı kullanıcılar için tek bir ilk kurulum — avatar seç (veya fotoğraf yükle), sana nasıl sesleneceğimizi ve munni’yi nerede kullandığını söyle (kategori önerilerini keskinleştirir), dilini koru veya değiştir ve uygulama kilidini kur — sekme çubuğu yolundan çekilmiş halde. Banka adımı karşılamadan çıktı; rehberli eğitim onu devralıyor.',
      },
      {
        en: 'Flags and clarity: language and country pickers now show real flag icons (bundled, so they work offline and on every platform), the space accounts screen gained a tutorial explaining the three account kinds, detaching an account now warns exactly what the space loses, and manual accounts pick their own currency.',
        nl: 'Vlaggen en duidelijkheid: taal- en landkiezers tonen nu echte vlagpictogrammen (meegeleverd, dus ze werken offline en op elk platform), het rekeningenscherm van de space kreeg een tutorial over de drie rekeningsoorten, ontkoppelen waarschuwt nu precies wat de space verliest, en handmatige rekeningen kiezen hun eigen valuta.',
        tr: 'Bayraklar ve netlik: dil ve ülke seçiciler artık gerçek bayrak simgeleri gösteriyor (pakete dahil — çevrimdışı ve her platformda çalışır), alanın hesaplar ekranı üç hesap türünü anlatan bir eğitim kazandı, hesap ayırma alanın tam olarak neyi kaybedeceğini söylüyor ve manuel hesaplar kendi para birimini seçiyor.',
      },
      {
        en: 'The bell now keeps a history: the last 200 actions in your space — who reviewed what, added a transaction, attached an account or created a budget — synced so every member sees the same trail.',
        nl: 'De bel houdt nu een geschiedenis bij: de laatste 200 acties in je space — wie wat beoordeelde, een transactie toevoegde, een rekening koppelde of een budget maakte — gesynchroniseerd zodat elk lid hetzelfde spoor ziet.',
        tr: 'Zil artık bir geçmiş tutuyor: alanındaki son 200 eylem — kim neyi inceledi, işlem ekledi, hesap bağladı veya bütçe oluşturdu — senkronize, böylece her üye aynı izi görür.',
      },
      {
        en: 'Accounts now come in three clear kinds: linked (open banking), imported (statement uploads) and manual. Only manual accounts take hand-typed transactions — imported ones are corrected by their next upload instead. Each space creates its own manual accounts right on its Financial accounts screen, and every row says where it came from: created in this space, your account, or shared by a member.',
        nl: 'Rekeningen zijn er nu in drie duidelijke soorten: gekoppeld (open banking), geïmporteerd (afschrift-uploads) en handmatig. Alleen handmatige rekeningen nemen zelf ingetypte transacties aan — geïmporteerde worden gecorrigeerd door hun volgende upload. Elke space maakt zijn eigen handmatige rekeningen direct op het scherm Financiële rekeningen, en elke rij vertelt waar ze vandaan komt: gemaakt in deze space, jouw rekening, of gedeeld door een lid.',
        tr: 'Hesaplar artık üç net türde: bağlı (açık bankacılık), aktarılmış (ekstre yüklemeleri) ve manuel. Yalnızca manuel hesaplar elle girilen işlem kabul eder — aktarılmışları bir sonraki yükleme düzeltir. Her alan kendi manuel hesaplarını doğrudan Finansal hesaplar ekranında oluşturur ve her satır nereden geldiğini söyler: bu alanda oluşturuldu, senin hesabın veya bir üye tarafından paylaşıldı.',
      },
      {
        en: 'Choosing offline mode now shows you the honest trade on its own screen first: what you keep (total privacy with zero telemetry, the full app working without internet, PIN or fingerprint lock) and what you give up (bank connections, sync and cloud backup, shared spaces) — before you create a profile.',
        nl: 'Wie voor offline modus kiest, ziet nu eerst eerlijk de afweging: wat je behoudt (volledige privacy zonder telemetrie, de volledige app zonder internet, pincode- of vingerafdrukvergrendeling) en wat je opgeeft (bankkoppelingen, synchronisatie en cloudback-up, gedeelde spaces) — vóór je een profiel aanmaakt.',
        tr: 'Çevrimdışı modu seçince artık önce dürüst bir değiş tokuş görürsün: neler seninle kalır (telemetrisiz tam gizlilik, internetsiz çalışan uygulamanın tamamı, PIN veya parmak izi kilidi) ve nelerden vazgeçersin (banka bağlantıları, senkronizasyon ve bulut yedeği, paylaşılan alanlar) — profil oluşturmadan önce.',
      },
    ],
  },
  {
    version: '2.21.0',
    date: '2026-07-20',
    items: [
      {
        en: 'Receipts, rebuilt around connections you control: store logins are now named connections — connect the same store twice, give each a name and icon, and choose per space who sees its receipts (housemates included, with owner or contributor rights). Receipts are pulled once, fetched automatically right after new bank transactions arrive, and matched to them — respecting the paying card when the receipt shows one. A space that gains a connection re-checks all its transactions for matches, receipts got their own place in the space settings with filters, and attaching one to a transaction is now a single flow with the best candidates up front.',
        nl: 'Bonnetjes, herbouwd rond koppelingen die jij beheert: winkellogins zijn nu benoemde koppelingen — koppel dezelfde winkel twee keer, geef elk een naam en icoon, en kies per space wie de bonnetjes ziet (huisgenoten incluis, met eigenaar- of bijdragerrechten). Bonnetjes worden één keer opgehaald, automatisch direct na nieuwe banktransacties, en eraan gekoppeld — met respect voor de betaalkaart als het bonnetje er een toont. Een space die een koppeling erbij krijgt, controleert al zijn transacties opnieuw op matches, bonnetjes kregen een eigen plek in de space-instellingen met filters, en een bonnetje aan een transactie hangen is nu één flow met de beste kandidaten vooraan.',
        tr: 'Fişler, senin yönettiğin bağlantılar etrafında yeniden kuruldu: mağaza girişleri artık adlandırılmış bağlantılar — aynı mağazayı iki kez bağla, her birine ad ve simge ver, fişlerini alan başına kimin göreceğini seç (sahip veya katkıcı yetkisiyle ev arkadaşları dahil). Fişler bir kez çekilir, yeni banka işlemleri gelir gelmez otomatik alınır ve onlarla eşleştirilir — fişte ödeme kartı görünüyorsa ona uyarak. Bağlantı kazanan bir alan tüm işlemlerini yeniden eşleşme için tarar, fişler alan ayarlarında filtreli kendi yerini aldı ve bir fişi işleme eklemek artık en iyi adaylar önde tek bir akış.',
      },
      {
        en: 'You can finally delete a connected bank account. It disconnects the bank, removes the account with its transactions and everything built on them from every space — and if someone else also linked the same account, only your connection goes, theirs stays untouched.',
        nl: 'Je kunt een gekoppelde bankrekening eindelijk verwijderen. Het verbreekt de bankkoppeling en haalt de rekening met transacties en alles wat erop gebouwd is uit elke space — en als iemand anders dezelfde rekening ook gekoppeld heeft, verdwijnt alleen jouw koppeling; die van hen blijft staan.',
        tr: 'Bağlı bir banka hesabını sonunda silebilirsin. Banka bağlantısını keser, hesabı işlemleriyle ve üzerine kurulu her şeyle birlikte tüm alanlardan kaldırır — aynı hesabı başka biri de bağladıysa yalnızca senin bağlantın gider, onlarınki olduğu gibi kalır.',
      },
      {
        en: 'Sharper day-to-day flows: manual accounts finally keep a live balance as you add and edit transactions, budgets show a per-period bar chart with days-until-reset and category rows that filter the payments, the category editor blocks a save when a category no longer fits the chosen type, counterparty and type open their own pickers on the transaction detail, destructive deletes all share one careful confirm sheet with a short cooldown, Home and detail sections reorder by drag, and the demo comes with six months of history plus a review backlog to try bulk-apply on.',
        nl: 'Scherpere dagelijkse flows: handmatige rekeningen houden eindelijk een live saldo bij terwijl je transacties toevoegt en bewerkt, budgetten tonen een staafgrafiek per periode met dagen-tot-reset en categorierijen die de betalingen filteren, de categoriebewerker blokkeert opslaan wanneer een categorie niet meer bij het gekozen type past, tegenpartij en type openen hun eigen kiezers op de transactiedetails, alle verwijderacties delen één zorgvuldig bevestigingspaneel met korte aftelling, Start- en detailsecties herschik je door te slepen, en de demo komt met zes maanden geschiedenis plus een beoordelingsachterstand om bulk-toepassen op te proberen.',
        tr: 'Daha keskin günlük akışlar: manuel hesaplar işlem ekleyip düzenledikçe nihayet canlı bakiye tutuyor, bütçeler dönem başına çubuk grafik, sıfırlanmaya kalan gün ve ödemeleri filtreleyen kategori satırları gösteriyor, kategori düzenleyici seçilen türe uymayan bir kategoriyle kaydetmeyi engelliyor, karşı taraf ve tür işlem detayında kendi seçicilerini açıyor, tüm silme işlemleri kısa geri sayımlı tek bir özenli onay sayfasını paylaşıyor, Ana ekran ve detay bölümleri sürükleyerek sıralanıyor ve demo, toplu uygulamayı denemek için altı aylık geçmiş ve bekleyen incelemelerle geliyor.',
      },
      {
        en: 'Accounts and spaces, clearer: each space now attaches accounts on its own Financial accounts screen — pick an existing account, set a start date, done — and detaching asks properly first. Account rows show when your bank last answered, with a reconnect hint when a connection has gone quiet. Two private spaces can no longer share a name, and identically-named shared spaces show who created them. New: onboarding offers to set up the app lock right away, and the language menu on the login screen closes when you tap elsewhere.',
        nl: 'Rekeningen en spaces, duidelijker: elke space koppelt rekeningen nu op zijn eigen scherm Financiële rekeningen — kies een bestaande rekening, stel een startdatum in, klaar — en ontkoppelen vraagt eerst netjes om bevestiging. Rekeningrijen tonen wanneer je bank voor het laatst antwoordde, met een herverbind-hint wanneer een koppeling stil is gevallen. Twee privé-spaces kunnen niet langer dezelfde naam dragen, en gedeelde spaces met dezelfde naam tonen wie ze heeft gemaakt. Nieuw: de onboarding biedt meteen aan de app-vergrendeling in te stellen, en het taalmenu op het inlogscherm sluit wanneer je ernaast tikt.',
        tr: 'Hesaplar ve alanlar daha net: her alan artık hesaplarını kendi Finansal hesaplar ekranında ekliyor — mevcut bir hesabı seç, başlangıç tarihini belirle, bitti — ve ayırma önce düzgünce onay istiyor. Hesap satırları bankanın en son ne zaman yanıt verdiğini gösteriyor; bağlantı sessizleştiğinde yeniden bağlanma ipucu beliriyor. İki özel alan artık aynı adı taşıyamıyor ve aynı adlı paylaşılan alanlar kimin oluşturduğunu gösteriyor. Yeni: karşılama akışı uygulama kilidini hemen kurmayı öneriyor ve giriş ekranındaki dil menüsü dışına dokununca kapanıyor.',
      },
      {
        en: 'A round of polish from your reports: the appearance setting is one clear light / dark / auto switch, "Moved to / from" is now called Counterparty and sits with type and categories in one grouped editor during review, icon search keeps the built-in icons visible when online results arrive, a picked account icon shows immediately (and bank syncs no longer overwrite your renames), and the stuck-button glitch after long-pressing a store login link is gone.',
        nl: 'Een polijstronde uit jouw meldingen: de weergave-instelling is één duidelijke licht / donker / auto-schakelaar, "Naar / van rekening" heet nu Tegenpartij en staat samen met type en categorieën in één gegroepeerde bewerker tijdens beoordelen, de icoonzoeker houdt de ingebouwde iconen zichtbaar wanneer online resultaten binnenkomen, een gekozen rekeningicoon verschijnt meteen (en banksynchronisaties overschrijven je hernoemingen niet meer), en de vastgelopen-knop-glitch na lang drukken op een winkel-loginlink is verholpen.',
        tr: 'Bildirimlerinden bir cila turu: görünüm ayarı tek ve net bir açık / koyu / otomatik anahtarı oldu, "Gittiği / geldiği hesap" artık Karşı taraf ve incelemede tür ile kategorilerle birlikte tek gruplu düzenleyicide duruyor, simge arama çevrimiçi sonuçlar gelince yerleşik simgeleri görünür tutuyor, seçilen hesap simgesi anında görünüyor (ve banka senkronizasyonları yeniden adlandırmalarını artık ezmiyor), mağaza giriş bağlantısına uzun basınca oluşan takılı-düğme hatası da giderildi.',
      },
    ],
  },
  {
    version: '2.20.1',
    date: '2026-07-20',
    items: [
      {
        en: 'Sync unclogged: one rejected change (a new topic or a set-aside) could silently block everything queued behind it — a hundred fresh store receipts included — and the app looked "offline" while the server was fine. The server now accepts what it should have, big uploads go in chunks that each land for good, and one stuck space can never freeze the others. Queued receipts sync through on their own after this update.',
        nl: 'Synchronisatie ontstopt: één afgewezen wijziging (een nieuw thema of opzij-zetten) kon stilletjes alles erachter blokkeren — honderd verse winkelbonnetjes incluis — en de app leek "offline" terwijl de server prima draaide. De server accepteert nu wat hij had moeten accepteren, grote uploads gaan in deelstukken die elk definitief landen, en één vastgelopen space kan de rest nooit meer bevriezen. Bonnetjes in de wachtrij synchroniseren na deze update vanzelf door.',
        tr: 'Senkronizasyon açıldı: reddedilen tek bir değişiklik (yeni bir konu veya kenara ayırma) arkasında sıraya girmiş her şeyi — yüz taze market fişi dahil — sessizce tıkayabiliyordu ve sunucu sapasağlamken uygulama "çevrimdışı" görünüyordu. Sunucu artık kabul etmesi gerekeni kabul ediyor, büyük yüklemeler her biri kalıcı olarak inen parçalar hâlinde gidiyor ve takılan tek bir alan diğerlerini asla donduramıyor. Kuyruktaki fişler bu güncellemeden sonra kendiliğinden senkronize olur.',
      },
    ],
  },
  {
    version: '2.20.0',
    date: '2026-07-19',
    items: [
      {
        en: 'Allocation grows up: every recurring cost now has its own set-aside envelope — one tap funds the suggested share, and a yearly bill on monthly periods suggests exactly 1/12 so the inevitable never surprises you. And you can group envelopes into your own topics: create "Fun", drop entertainment and coffee in, and watch one subtotal instead of five rows.',
        nl: 'Toewijzen wordt volwassen: elke terugkerende kostenpost heeft nu een eigen opzij-zet-envelop — één tik dekt het voorgestelde deel, en een jaarlijkse rekening op maandperiodes stelt precies 1/12 voor zodat het onvermijdelijke je nooit verrast. En je kunt enveloppen groeperen in eigen thema\'s: maak "Fun", stop entertainment en koffie erin, en volg één subtotaal in plaats van vijf rijen.',
        tr: 'Tahsis büyüyor: her düzenli giderin artık kendi kenara-ayırma zarfı var — tek dokunuş önerilen payı karşılar; aylık dönemlerde yıllık bir fatura tam 1/12 önerir, kaçınılmaz olan seni asla şaşırtmaz. Zarfları kendi konularında da gruplayabilirsin: "Keyif" oluştur, eğlenceyi ve kahveyi içine at, beş satır yerine tek ara toplamı izle.',
      },
      {
        en: 'The admin console got a facelift — one consistent control language, calmer cards, and prediction keywords finally speak human: category names with the id as a subtitle, and a proper picker instead of typing ids.',
        nl: 'De beheerconsole kreeg een opknapbeurt — één consistente bedieningstaal, rustigere kaarten, en voorspellingstrefwoorden spreken eindelijk mensentaal: categorienamen met het id als ondertitel, en een echte kiezer in plaats van id\'s typen.',
        tr: 'Yönetim konsolu yenilendi — tek tutarlı kontrol dili, daha sakin kartlar; tahmin anahtar kelimeleri sonunda insanca konuşuyor: kimlik alt başlık olmak üzere kategori adları ve kimlik yazmak yerine gerçek bir seçici.',
      },
    ],
  },
  {
    version: '2.19.1',
    date: '2026-07-19',
    items: [
      {
        en: 'You stay signed in across app updates now. Every update restarts the app, and a start-up race could throw away a perfectly healthy session — requests fired before the sign-in state finished loading were mistaken for an expired login. The app now waits for the session to restore before talking to the server, and only a genuinely rejected login can sign you out.',
        nl: 'Je blijft nu ingelogd na app-updates. Elke update herstart de app, en een opstartrace kon een prima gezonde sessie weggooien — verzoeken die vertrokken vóór de inlogstatus geladen was, werden aangezien voor een verlopen login. De app wacht nu tot de sessie hersteld is voor hij met de server praat, en alleen een écht afgewezen login kan je nog uitloggen.',
        tr: 'Artık uygulama güncellemelerinde oturumun açık kalıyor. Her güncelleme uygulamayı yeniden başlatır ve bir açılış yarışı gayet sağlıklı bir oturumu çöpe atabiliyordu — oturum durumu yüklenmeden çıkan istekler süresi dolmuş giriş sanılıyordu. Uygulama artık sunucuyla konuşmadan önce oturumun geri yüklenmesini bekliyor; seni ancak gerçekten reddedilen bir giriş oturumdan çıkarabilir.',
      },
    ],
  },
  {
    version: '2.19.0',
    date: '2026-07-19',
    items: [
      {
        en: 'Two small clarity fixes: the category editor in review now says "Done" instead of "Save" (it only stages your choice — Confirm on the card is what writes), and removing a member from a space asks for confirmation first, spelling out what they lose.',
        nl: 'Twee kleine duidelijkheidsverbeteringen: de categoriebewerker in beoordelen zegt nu "Klaar" in plaats van "Opslaan" (het zet je keuze alleen klaar — Bevestigen op de kaart schrijft pas), en een lid uit een space verwijderen vraagt eerst om bevestiging, met uitleg over wat diegene verliest.',
        tr: 'İki küçük netlik düzeltmesi: incelemedeki kategori düzenleyici artık "Kaydet" yerine "Tamam" diyor (yalnızca seçimini hazırlar — asıl yazan, karttaki Onayla), ve bir üyeyi alandan çıkarmak önce neyi kaybedeceğini açıklayarak onay istiyor.',
      },
    ],
  },
  {
    version: '2.18.1',
    date: '2026-07-19',
    items: [
      {
        en: 'Family accounts, done right: when two people each connect the same shared bank account, both consents stay respected — one person\'s cleanup can never cut off the other\'s access, and the data still arrives once for everyone. Also: deleting your account in the test app no longer touches the login identity the real app uses.',
        nl: 'Gezinsrekeningen, goed geregeld: wanneer twee mensen allebei dezelfde gedeelde bankrekening koppelen, blijven beide toestemmingen gerespecteerd — de opruiming van de één kan nooit de toegang van de ander afsnijden, en de data komt nog steeds één keer binnen voor iedereen. Ook: je account verwijderen in de testapp raakt niet langer de inlogidentiteit die de echte app gebruikt.',
        tr: 'Aile hesapları hakkıyla: iki kişi aynı ortak banka hesabını ayrı ayrı bağladığında iki rıza da korunur — birinin temizliği diğerinin erişimini asla kesemez ve veri herkes için yine tek sefer gelir. Ayrıca: test uygulamasında hesabını silmek, gerçek uygulamanın kullandığı giriş kimliğine artık dokunmuyor.',
      },
    ],
  },
  {
    version: '2.18.0',
    date: '2026-07-19',
    items: [
      {
        en: 'Leaving a shared space now cleans up after itself: accounts someone else shared there disappear from your overview instead of lingering forever. When the account\'s owner leaves while others stay, it shows as archived for them — history stays readable, new data stops. And duplicate bank consents tidy themselves: your account automatically rides the newest consent while older duplicates are released.',
        nl: 'Een gedeelde space verlaten ruimt nu netjes op: accounts die iemand anders daar deelde verdwijnen uit je overzicht in plaats van eeuwig te blijven hangen. Vertrekt de eigenaar van het account terwijl anderen blijven, dan zien zij het als gearchiveerd — geschiedenis blijft leesbaar, nieuwe data stopt. Dubbele banktoestemmingen ruimen zichzelf op: je account rijdt automatisch op de nieuwste toestemming en oudere duplicaten worden vrijgegeven.',
        tr: 'Paylaşılan bir alandan ayrılmak artık arkasını topluyor: başkasının orada paylaştığı hesaplar sonsuza dek takılı kalmak yerine genel bakışından kayboluyor. Hesabın sahibi ayrılıp diğerleri kalırsa, onlar için arşivlenmiş görünür — geçmiş okunabilir kalır, yeni veri durur. Yinelenen banka rızaları da kendini topluyor: hesabın otomatik olarak en yeni rızaya biner, eski kopyalar serbest bırakılır.',
      },
    ],
  },
  {
    version: '2.17.0',
    date: '2026-07-19',
    items: [
      {
        en: 'Notifications now actually reach your phone: friend requests, space invites and new-transaction alerts show up even when munni is closed, in your own language. Under the hood the web app\'s offline worker was silently broken — repaired, so installed web apps cache and push again.',
        nl: 'Meldingen bereiken je telefoon nu echt: vriendschapsverzoeken, space-uitnodigingen en nieuwe-transactiemeldingen verschijnen ook als munni dicht is, in je eigen taal. Onder de motorkap was de offline-worker van de webapp stilletjes kapot — gerepareerd, dus geïnstalleerde webapps cachen en pushen weer.',
        tr: 'Bildirimler artık telefonuna gerçekten ulaşıyor: arkadaşlık istekleri, alan davetleri ve yeni işlem uyarıları munni kapalıyken bile kendi dilinde görünüyor. Kaputun altında web uygulamasının çevrimdışı çalışanı sessizce bozulmuştu — onarıldı; kurulu web uygulamaları yeniden önbelleğe alıp bildirim gösteriyor.',
      },
      {
        en: 'Review starts fresh every visit — skipped cards return to the top of the deck when you come back later. Drilling into a category from a past period now keeps that period instead of snapping back to today, and bottom sheets no longer get stranded halfway up the screen when the keyboard closes on iPhone.',
        nl: 'Beoordelen begint elk bezoek opnieuw — overgeslagen kaarten liggen weer bovenop als je later terugkomt. Doorklikken naar een categorie vanuit een eerdere periode houdt nu die periode vast in plaats van terug te springen naar vandaag, en panelen blijven niet langer halverwege het scherm hangen wanneer het toetsenbord sluit op iPhone.',
        tr: 'İnceleme her ziyarette baştan başlıyor — atlanan kartlar sonra döndüğünde yeniden destenin üstünde. Geçmiş bir dönemden kategoriye inmek artık o dönemi koruyor, bugüne geri fırlamıyor; iPhone\'da klavye kapandığında alt paneller de ekranın ortasında asılı kalmıyor.',
      },
    ],
  },
  {
    version: '2.16.0',
    date: '2026-07-18',
    items: [
      {
        en: 'Bank connections no longer get lost half-way: when your bank\'s daily data budget runs out mid-link, the connection is saved anyway and munni finishes the job automatically once the budget resets — approved consents can\'t float in limbo anymore. Signing in also got steadier: parallel token refreshes no longer race each other into a forced re-login.',
        nl: 'Bankkoppelingen raken niet langer halverwege zoek: raakt het dagelijkse databudget van je bank op tijdens het koppelen, dan wordt de verbinding toch bewaard en maakt munni het werk automatisch af zodra het budget herstelt — goedgekeurde toestemmingen kunnen niet meer in het luchtledige zweven. Inloggen werd ook stabieler: parallelle tokenverversingen jagen elkaar niet langer een gedwongen herlogin in.',
        tr: 'Banka bağlantıları artık yarı yolda kaybolmuyor: bankanın günlük veri bütçesi bağlantı sırasında biterse bağlantı yine de kaydediliyor ve bütçe yenilenince munni işi otomatik tamamlıyor — onaylanmış rızalar artık boşlukta süzülemez. Giriş de sağlamlaştı: paralel jeton yenilemeleri artık birbirini zorla yeniden girişe sürüklemiyor.',
      },
      {
        en: 'Goals got their own cover pictures — houses, cars, travel, savings and more saving-for themes instead of borrowed event scenes.',
        nl: 'Doelen kregen hun eigen omslagfoto\'s — huizen, auto\'s, reizen, sparen en meer spaarthema\'s in plaats van geleende evenementbeelden.',
        tr: 'Hedefler kendi kapak resimlerine kavuştu — ödünç etkinlik sahneleri yerine ev, araba, seyahat, birikim ve daha fazla biriktirme teması.',
      },
    ],
  },
  {
    version: '2.15.0',
    date: '2026-07-18',
    items: [
      {
        en: 'Goals can carry a picture now, just like events — pick a bundled cover or upload your own, shown on the list and the goal itself. The event form\'s date fields render reliably on every device, and the "update available" note on iPhone now opens TestFlight directly.',
        nl: 'Doelen kunnen nu een afbeelding dragen, net als evenementen — kies een meegeleverde omslag of upload je eigen, getoond in de lijst en op het doel zelf. De datumvelden van het evenementformulier renderen betrouwbaar op elk apparaat, en de "update beschikbaar"-melding op iPhone opent nu direct TestFlight.',
        tr: 'Hedefler artık etkinlikler gibi resim taşıyabiliyor — hazır bir kapak seç ya da kendininkini yükle; listede ve hedefin kendisinde görünür. Etkinlik formunun tarih alanları her cihazda güvenilir görüntüleniyor ve iPhone\'daki "güncelleme var" notu artık doğrudan TestFlight\'ı açıyor.',
      },
    ],
  },
  {
    version: '2.14.0',
    date: '2026-07-18',
    items: [
      {
        en: 'Review became a full workbench: every decision — counterparty, type, categories, recurring cost and now events — is an editable row on a calmer, compact card. Missing something? Create a category, recurring cost or event straight from its picker; the deck keeps your place, even when you wander off mid-review. And "also apply to similar" now carries the whole decision to the siblings, not just the category.',
        nl: 'Beoordelen werd een volwaardige werkbank: elke beslissing — tegenpartij, type, categorieën, terugkerende kosten en nu ook evenementen — is een bewerkbare rij op een rustigere, compacte kaart. Mis je iets? Maak een categorie, terugkerende kostenpost of evenement direct vanuit de kiezer; het dek onthoudt je plek, ook als je tussendoor wegloopt. En "ook toepassen op vergelijkbare" neemt nu de hele beslissing mee naar de broertjes, niet alleen de categorie.',
        tr: 'İnceleme tam bir çalışma tezgahı oldu: her karar — karşı taraf, tür, kategoriler, düzenli ödeme ve artık etkinlikler — daha sakin, kompakt bir kartta düzenlenebilir bir satır. Bir şey mi eksik? Kategoriyi, düzenli ödemeyi veya etkinliği doğrudan seçicisinden oluştur; desteden ayrılsan bile kaldığın yer korunur. "Benzerlere de uygula" artık yalnızca kategoriyi değil kararın tamamını kardeşlere taşıyor.',
      },
      {
        en: 'Native sign-in loses its last popup: login and logout return through verified https links on the new builds. Also: budget category picking got search and folded groups, progress bars animate again when you switch periods, the budget back-arrow stops at your first cycle, and every Home block has a "See all".',
        nl: 'Native inloggen verliest zijn laatste popup: in- en uitloggen keren terug via geverifieerde https-links op de nieuwe builds. Verder: budgetcategorieën kiezen kreeg zoeken en ingeklapte groepen, voortgangsbalken animeren weer bij periodewissels, de terugpijl van budgetten stopt bij je eerste cyclus, en elk Start-blok heeft een "Bekijk alles".',
        tr: 'Yerel giriş son penceresini de kaybetti: yeni sürümlerde giriş ve çıkış doğrulanmış https bağlantılarıyla dönüyor. Ayrıca: bütçe kategorisi seçimine arama ve katlanmış gruplar geldi, ilerleme çubukları dönem değişiminde yeniden animasyonlu, bütçenin geri oku ilk döngünde duruyor ve her Ana sayfa bloğunda "Tümünü gör" var.',
      },
      {
        en: 'Transaction detail: the counterparty row moved above the type row, matching how you read a transfer.',
        nl: 'Transactiedetail: de tegenpartijrij staat nu boven de typerij, zoals je een overboeking leest.',
        tr: 'İşlem detayı: karşı taraf satırı, bir transferi okuma sırana uyacak şekilde tür satırının üstüne taşındı.',
      },
    ],
  },
  {
    version: '2.13.1',
    date: '2026-07-18',
    items: [
      {
        en: 'Renaming a transaction no longer sends the sheet flying off-screen when the keyboard opens, and a refused bank connection now shows the provider\'s own words — so a "forbidden" tells you exactly what to fix in their portal.',
        nl: 'Een transactie hernoemen laat het paneel niet langer van het scherm vliegen wanneer het toetsenbord opent, en een geweigerde bankkoppeling toont nu de eigen woorden van de aanbieder — een "forbidden" vertelt je precies wat je in hun portaal moet aanpassen.',
        tr: 'Bir işlemi yeniden adlandırmak, klavye açıldığında paneli artık ekran dışına uçurmuyor; reddedilen bir banka bağlantısı da artık sağlayıcının kendi ifadesini gösteriyor — bir "forbidden" onların panelinde tam olarak neyi düzelteceğini söylüyor.',
      },
    ],
  },
  {
    version: '2.13.0',
    date: '2026-07-18',
    items: [
      {
        en: 'Real app links: bank-consent returns and split invites are now verified https links that open the app directly — no more "Open in munni?" popup on iPhone once the new build is installed. Invite links work as normal web links for everyone else.',
        nl: 'Echte app-links: terugkeer na banktoestemming en split-uitnodigingen zijn nu geverifieerde https-links die de app direct openen — geen "Openen in munni?"-popup meer op iPhone zodra de nieuwe build is geïnstalleerd. Uitnodigingslinks werken als gewone weblinks voor iedereen anders.',
        tr: 'Gerçek uygulama bağlantıları: banka onayı dönüşleri ve bölüşme davetleri artık uygulamayı doğrudan açan doğrulanmış https bağlantıları — yeni sürüm kurulduktan sonra iPhone\'da "munni\'de aç?" penceresi yok. Davet bağlantıları diğer herkes için normal web bağlantısı olarak çalışır.',
      },
      {
        en: 'Transaction detail refined: one Edit button for the whole categories block, the type row reads value-first like its neighbours, the Details rows carry icons, and the duplicate struck-through amount left the header.',
        nl: 'Transactiedetail verfijnd: één Bewerken-knop voor het hele categorieënblok, de typeregel toont eerst de waarde net als zijn buren, de Details-regels hebben iconen, en het dubbele doorgestreepte bedrag is uit de kop verdwenen.',
        tr: 'İşlem detayı inceltildi: tüm kategoriler bloğu için tek Düzenle düğmesi, tür satırı komşuları gibi önce değeri gösteriyor, Detay satırlarında simgeler var ve başlıktaki mükerrer üstü çizili tutar kaldırıldı.',
      },
      {
        en: 'Categories feel consistent: holding your own sub-category now opens an action menu (edit, move) just like main categories — the accidental drag is gone — and every hold answers with a small vibration so you know the menu is coming. The tour explains it.',
        nl: 'Categorieën voelen consistent: je eigen subcategorie vasthouden opent nu een actiemenu (bewerken, verplaatsen) net als hoofdcategorieën — het onbedoelde slepen is weg — en elk vasthouden antwoordt met een kleine tril zodat je weet dat het menu komt. De tour legt het uit.',
        tr: 'Kategoriler tutarlı: kendi alt kategorini basılı tutmak artık ana kategoriler gibi bir işlem menüsü açıyor (düzenle, taşı) — istenmeyen sürükleme kalktı — ve her basılı tutuş menünün geleceğini bildiren küçük bir titreşimle yanıt veriyor. Tur bunu anlatıyor.',
      },
    ],
  },
  {
    version: '2.12.2',
    date: '2026-07-18',
    items: [
      {
        en: 'Enable Banking connections work again: a low-level key-handling bug made every bank list request after the first one fail — fixed for good, with the failure reason on screen if anything else ever goes wrong. And your profile picture now survives a reinstall: the Settings header fetches it from your account instead of waiting for a re-save.',
        nl: 'Enable Banking-koppelingen werken weer: een laag-niveau sleutelfout liet elk banklijst-verzoek na het eerste mislukken — definitief opgelost, met de foutreden in beeld als er ooit iets anders misgaat. En je profielfoto overleeft nu een herinstallatie: de Instellingen-kop haalt hem uit je account in plaats van te wachten op opnieuw opslaan.',
        tr: 'Enable Banking bağlantıları yeniden çalışıyor: düşük seviyeli bir anahtar hatası ilkinden sonraki her banka listesi isteğini başarısız kılıyordu — kalıcı olarak düzeltildi; başka bir şey ters giderse nedeni ekranda. Profil fotoğrafın da artık yeniden kurulumdan sağ çıkıyor: Ayarlar başlığı yeniden kaydetmeyi beklemek yerine onu hesabından alıyor.',
      },
    ],
  },
  {
    version: '2.12.1',
    date: '2026-07-18',
    items: [
      {
        en: 'Changing your password on one device no longer traps other devices in a sign-in loop: a failed sign-in now cleans up after itself, so the next attempt starts fresh — no more deleting the app or clearing the browser to recover.',
        nl: 'Je wachtwoord wijzigen op één apparaat zet andere apparaten niet langer vast in een inloglus: een mislukte aanmelding ruimt nu zichzelf op, zodat de volgende poging schoon begint — nooit meer de app verwijderen of de browser wissen om te herstellen.',
        tr: 'Bir cihazda şifreni değiştirmek diğer cihazları artık giriş döngüsüne hapsetmiyor: başarısız bir giriş artık kendini temizliyor, böylece sonraki deneme temiz başlıyor — kurtarmak için uygulamayı silmek ya da tarayıcıyı temizlemek yok.',
      },
    ],
  },
  {
    version: '2.12.0',
    date: '2026-07-18',
    items: [
      {
        en: 'Bank connections are reliable again: a completed consent could be processed twice behind the scenes, which burned the bank\'s daily quota and made connecting look broken — it now completes exactly once, and any failure tells you the provider\'s actual reason.',
        nl: 'Bankkoppelingen zijn weer betrouwbaar: een afgeronde toestemming kon achter de schermen dubbel verwerkt worden, wat het daglimiet van de bank opbrandde en koppelen kapot deed lijken — het rondt nu precies één keer af, en elke fout vertelt de echte reden van de aanbieder.',
        tr: 'Banka bağlantıları yeniden güvenilir: tamamlanan bir onay arka planda iki kez işlenebiliyordu; bu, bankanın günlük kotasını tüketip bağlantıyı bozuk gösteriyordu — artık tam olarak bir kez tamamlanıyor ve her hata sağlayıcının gerçek nedenini söylüyor.',
      },
      {
        en: 'Give transactions your own names: rename any transaction in its detail — apply it to similar ones in one go, and munni remembers, renaming future arrivals of that merchant automatically. The bank\'s original always stays visible under Details, and predictions read your names too.',
        nl: 'Geef transacties je eigen namen: hernoem elke transactie in het detail — pas het in één keer toe op vergelijkbare, en munni onthoudt het en hernoemt toekomstige transacties van die winkel automatisch. Het origineel van de bank blijft altijd zichtbaar onder Details, en voorspellingen lezen jouw namen ook.',
        tr: 'İşlemlere kendi adlarını ver: herhangi bir işlemi detayında yeniden adlandır — benzerlerine tek seferde uygula; munni bunu hatırlar ve o satıcının gelecekteki işlemlerini otomatik yeniden adlandırır. Bankanın orijinali her zaman Detaylar altında görünür kalır ve tahminler senin adlarını da okur.',
      },
      {
        en: 'The transaction detail reorganized into calm blocks: account & type, categories (edited through the same split flow as review, starting from one category), actions, and a details block with the original amount, original title and bank data. The transactions tab\'s quick filter now surfaces Uncategorized instead of Unreviewed.',
        nl: 'De transactiedetails zijn gereorganiseerd in rustige blokken: rekening & type, categorieën (bewerkt via dezelfde splitsstroom als beoordelen, beginnend met één categorie), acties, en een detailblok met het oorspronkelijke bedrag, de oorspronkelijke titel en bankgegevens. De sneltoets in het transactietabblad toont nu Ongecategoriseerd in plaats van Onbeoordeeld.',
        tr: 'İşlem detayı sakin bloklara yeniden düzenlendi: hesap ve tür, kategoriler (incelemedeki bölüşme akışıyla, tek kategoriden başlayarak düzenlenir), işlemler ve orijinal tutar, orijinal başlık ile banka verilerini içeren detay bloğu. İşlemler sekmesindeki hızlı filtre artık İncelenmemiş yerine Kategorisiz gösteriyor.',
      },
    ],
  },
  {
    version: '2.11.0',
    date: '2026-07-18',
    items: [
      {
        en: 'Everything unfolds smoothly now: category groups, spending drill-downs and insights animate open instead of snapping, and on desktop the list gently slides aside for the detail pane instead of the page rebuilding. In review, the "also apply" bar flies along with the card.',
        nl: 'Alles klapt nu soepel uit: categoriegroepen, uitgaven-details en inzichten openen met een animatie in plaats van te knippen, en op desktop schuift de lijst rustig opzij voor het detailpaneel in plaats van dat de pagina opnieuw opbouwt. Bij beoordelen vliegt de "ook toepassen"-balk mee met de kaart.',
        tr: 'Artık her şey akıcı açılıyor: kategori grupları, harcama detayları ve içgörüler aniden değil animasyonla açılıyor; masaüstünde liste, sayfa yeniden kurulmak yerine detay paneli için usulca kenara kayıyor. İncelemede "şunlara da uygula" çubuğu kartla birlikte uçuyor.',
      },
      {
        en: 'Review will not let an "Uncategorized" slip through anymore — Confirm stays off until a real category is picked (transfers excepted). Bank logos in the connect list now come from munni\'s own server, so they load reliably, and a failed bank connection finally tells you the provider\'s actual reason.',
        nl: 'Beoordelen laat "Ongecategoriseerd" niet meer door — Bevestigen blijft uit tot een echte categorie is gekozen (behalve bij overboekingen). Banklogo\'s in de koppellijst komen nu van munni\'s eigen server en laden dus betrouwbaar, en een mislukte bankkoppeling vertelt eindelijk de echte reden van de aanbieder.',
        tr: 'İnceleme artık "Kategorisiz" olanı geçirmiyor — gerçek bir kategori seçilene kadar Onayla kapalı kalıyor (transferler hariç). Bağlantı listesindeki banka logoları artık munni\'nin kendi sunucusundan geliyor ve güvenilir yükleniyor; başarısız bir banka bağlantısı da sonunda sağlayıcının gerçek nedenini söylüyor.',
      },
      {
        en: 'The encrypted-storage beta on iPhone is fixed — a data-format quirk froze the first sync at "connecting"; it now completes. Shop logins got their own door under Settings, and category headers grew to a comfortable size.',
        nl: 'De bèta voor versleutelde opslag op iPhone is gerepareerd — een dataformaat-eigenaardigheid bevroor de eerste synchronisatie bij "verbinden"; die rondt nu af. Winkellogins kregen hun eigen ingang onder Instellingen, en categoriekoppen kregen een comfortabel formaat.',
        tr: 'iPhone\'daki şifreli depolama betası düzeltildi — bir veri biçimi tuhaflığı ilk eşitlemeyi "bağlanıyor"da donduruyordu; artık tamamlanıyor. Mağaza girişleri Ayarlar altında kendi kapısına kavuştu ve kategori başlıkları rahat bir boyuta büyüdü.',
      },
    ],
  },
  {
    version: '2.10.0',
    date: '2026-07-18',
    items: [
      {
        en: 'Review feels alive: confirmed and skipped cards fly off while the next slides in, the prediction reason sits right inside the category editor, and the whole "also apply" bar is tappable. No auto-detected subscription? Link any recurring cost to the card by hand.',
        nl: 'Beoordelen voelt levendig: bevestigde en overgeslagen kaarten vliegen weg terwijl de volgende binnenschuift, de voorspellingsreden staat direct in de categorie-editor, en de hele "ook toepassen"-balk is tikbaar. Geen automatisch herkend abonnement? Koppel elke terugkerende kostenpost handmatig aan de kaart.',
        tr: 'İnceleme canlı hissettiriyor: onaylanan ve atlanan kartlar uçup giderken sıradaki içeri kayıyor, tahmin gerekçesi doğrudan kategori düzenleyicide duruyor ve "şunlara da uygula" çubuğunun tamamı dokunulabilir. Otomatik algılanan abonelik yok mu? Herhangi bir düzenli ödemeyi karta elle bağla.',
      },
      {
        en: 'The transaction detail listens to you: a bulk recategorize now shows the affected transactions so you pick exactly which ones change, and "Customize this view" reorders or hides the reimbursement, receipt and notes sections per space.',
        nl: 'De transactiedetails luisteren naar je: bulk-hercategoriseren toont nu de geraakte transacties zodat je precies kiest welke veranderen, en "Deze weergave aanpassen" sorteert of verbergt de secties voor terugbetalingen, bonnen en notities per space.',
        tr: 'İşlem detayı seni dinliyor: toplu yeniden kategorileme artık etkilenen işlemleri gösteriyor, böylece tam olarak hangilerinin değişeceğini seçiyorsun; "Bu görünümü özelleştir" ise geri ödeme, fiş ve not bölümlerini alan başına sıralıyor veya gizliyor.',
      },
      {
        en: 'Sign-up now lets you pick your currency (the country only suggests one), split invites share as a normal https link that opens anywhere, category rows glow while you hold them, and the app heals itself after a long sleep instead of asking you to sign in again.',
        nl: 'Bij aanmelden kies je nu je valuta (het land stelt er alleen één voor), split-uitnodigingen delen als een gewone https-link die overal opent, categorierijen lichten op terwijl je ze vasthoudt, en de app herstelt zichzelf na een lange slaap in plaats van je opnieuw te laten inloggen.',
        tr: 'Kayıt olurken artık para birimini sen seçiyorsun (ülke yalnızca öneriyor), bölüşme davetleri her yerde açılan normal bir https bağlantısı olarak paylaşılıyor, kategori satırları basılı tutarken parlıyor ve uygulama uzun uykudan sonra tekrar giriş istemek yerine kendini onarıyor.',
      },
    ],
  },
  {
    version: '2.9.0',
    date: '2026-07-17',
    items: [
      {
        en: 'App flows return home again: connecting a bank brings you back into the app instead of stranding you in the browser, and signing out lands cleanly on the login screen. The encrypted-storage beta can no longer lock the app out — if it fails to open, munni falls back safely and keeps working.',
        nl: 'App-stromen komen weer thuis: een bank koppelen brengt je terug in de app in plaats van je in de browser achter te laten, en uitloggen landt netjes op het inlogscherm. De bèta voor versleutelde opslag kan de app niet meer buitensluiten — als openen mislukt, valt munni veilig terug en blijft alles werken.',
        tr: 'Uygulama akışları eve dönüyor: banka bağlamak seni tarayıcıda bırakmak yerine uygulamaya geri getiriyor ve çıkış yapmak düzgünce giriş ekranına iniyor. Şifreli depolama betası artık uygulamayı kilitleyemez — açılamazsa munni güvenle geri döner ve çalışmaya devam eder.',
      },
      {
        en: 'New: your shop logins (Albert Heijn, Jumbo) can now follow you to your other devices — end-to-end encrypted, so munni’s servers can never read them. Turn it on under Shopping connections; new devices join after you compare a 6-digit code and approve them.',
        nl: 'Nieuw: je winkellogins (Albert Heijn, Jumbo) kunnen nu meereizen naar je andere apparaten — end-to-end versleuteld, dus de servers van munni kunnen ze nooit lezen. Zet het aan onder Winkelkoppelingen; nieuwe apparaten doen mee nadat je een 6-cijferige code vergelijkt en ze goedkeurt.',
        tr: 'Yeni: mağaza girişlerin (Albert Heijn, Jumbo) artık diğer cihazlarına da gelebilir — uçtan uca şifreli, yani munni sunucuları onları asla okuyamaz. Alışveriş bağlantıları altından aç; yeni cihazlar 6 haneli kodu karşılaştırıp onaylamanla katılır.',
      },
      {
        en: 'Review reads better: the type and categories share the same larger text, and the card names the account the money left. Recurring cost payments show their dates.',
        nl: 'Beoordelen leest prettiger: het type en de categorieën delen dezelfde grotere tekst, en de kaart toont de rekening waar het geld vandaan kwam. Betalingen van terugkerende kosten tonen hun datum.',
        tr: 'İnceleme daha iyi okunuyor: tür ve kategoriler aynı büyük yazıyı paylaşıyor ve kart paranın çıktığı hesabı gösteriyor. Yinelenen gider ödemeleri tarihlerini gösteriyor.',
      },
    ],
  },
  {
    version: '2.8.0',
    date: '2026-07-17',
    items: [
      {
        en: 'PayPal purchases no longer count twice: when your PayPal account and the bank account that funds it are both connected, the funding debits automatically become transfers and the real purchase is counted once, on the PayPal side. Unmatched PayPal charges pre-select the PayPal counterparty on the review card — one tap confirms.',
        nl: 'PayPal-aankopen tellen niet langer dubbel: wanneer je PayPal-rekening en de bankrekening die haar voedt beide gekoppeld zijn, worden de afschrijvingen automatisch overboekingen en telt de echte aankoop één keer, aan de PayPal-kant. Niet-gematchte PayPal-afschrijvingen krijgen de PayPal-tegenpartij alvast voorgeselecteerd op de beoordelingskaart — één tik bevestigt.',
        tr: 'PayPal alışverişleri artık iki kez sayılmıyor: PayPal hesabın ve onu besleyen banka hesabın ikisi de bağlıyken, besleme çekimleri otomatik olarak transfere dönüşür ve gerçek alışveriş bir kez, PayPal tarafında sayılır. Eşleşmeyen PayPal çekimleri inceleme kartında PayPal karşı tarafını önceden seçili getirir — tek dokunuş onaylar.',
      },
    ],
  },
  {
    version: '2.7.0',
    date: '2026-07-17',
    items: [
      {
        en: 'The central category list is now fully manageable: when a built-in category is retired, its transactions quietly return to review as Uncategorized instead of pointing nowhere. Fresh installs ship with the latest category improvements baked in — offline profiles included.',
        nl: 'De centrale categorielijst is nu volledig beheerbaar: wanneer een ingebouwde categorie wordt uitgefaseerd, keren de transacties netjes terug naar beoordeling als Ongecategoriseerd in plaats van nergens naar te wijzen. Nieuwe installaties bevatten de nieuwste categorieverbeteringen — ook offline profielen.',
        tr: 'Merkezi kategori listesi artık tamamen yönetilebilir: yerleşik bir kategori emekli edildiğinde işlemleri hiçliğe işaret etmek yerine sessizce Kategorisiz olarak incelemeye döner. Yeni kurulumlar en güncel kategori iyileştirmeleriyle gelir — çevrimdışı profiller dahil.',
      },
    ],
  },
  {
    version: '2.6.0',
    date: '2026-07-17',
    items: [
      {
        en: 'The category screen breathes: groups start collapsed and unfold with a tap, hold a group for its actions, and the icon picker now searches the entire 7,000+ icon set — fully offline.',
        nl: 'Het categoriescherm ademt: groepen starten ingeklapt en vouwen open met een tik, houd een groep vast voor de acties, en de icoonkiezer doorzoekt nu de volledige set van 7.000+ iconen — volledig offline.',
        tr: 'Kategori ekranı ferahladı: gruplar kapalı başlar ve dokununca açılır, işlemler için gruba basılı tut, simge seçici artık 7.000+ simgenin tamamında arama yapıyor — tamamen çevrimdışı.',
      },
      {
        en: 'Desktop feels native now: pop-ups open as centered dialogs instead of side panels, transaction details close with an ✕, the list got wider, and receipts say "Upload" where there is no camera. Demo mode announces itself clearly, and the offline notice is friendlier about why munni is unreachable.',
        nl: 'Desktop voelt nu native: pop-ups openen als gecentreerde vensters in plaats van zijpanelen, transactiedetails sluiten met een ✕, de lijst werd breder, en bonnen zeggen "Uploaden" waar geen camera is. De demomodus kondigt zichzelf duidelijk aan, en de offline-melding is vriendelijker over waarom munni onbereikbaar is.',
        tr: 'Masaüstü artık yerli hissettiriyor: pencereler yan panel yerine ortalanmış diyalog olarak açılıyor, işlem detayı ✕ ile kapanıyor, liste genişledi ve kamera olmayan yerde fişler "Yükle" diyor. Demo modu kendini açıkça belli ediyor ve çevrimdışı bildirimi munni’ye neden ulaşılamadığı konusunda daha nazik.',
      },
    ],
  },
  {
    version: '2.5.0',
    date: '2026-07-17',
    items: [
      {
        en: 'The built-in category list and the import prediction rules can now be updated centrally — improvements arrive on your device with the next sync, no app update needed. Nothing changes for you today; your categories and history stay exactly as they are.',
        nl: 'De ingebouwde categorielijst en de voorspellingsregels voor imports kunnen nu centraal worden bijgewerkt — verbeteringen komen bij de volgende synchronisatie op je apparaat, zonder app-update. Er verandert vandaag niets voor jou; je categorieën en geschiedenis blijven precies zoals ze zijn.',
        tr: 'Yerleşik kategori listesi ve içe aktarma tahmin kuralları artık merkezi olarak güncellenebiliyor — iyileştirmeler bir sonraki eşitlemeyle cihazına gelir, uygulama güncellemesi gerekmez. Bugün senin için hiçbir şey değişmiyor; kategorilerin ve geçmişin olduğu gibi kalıyor.',
      },
    ],
  },
  {
    version: '2.4.0',
    date: '2026-07-17',
    items: [
      {
        en: 'Manual transactions grew up: set the type, counter account and recurring cost right in the form, and delete a manual transaction when it was a mistake. Automatically synced bank accounts no longer accept manual entries — the bank is their single source of truth.',
        nl: 'Handmatige transacties zijn volwassen geworden: stel het type, de tegenrekening en de terugkerende kosten direct in het formulier in, en verwijder een handmatige transactie als die een vergissing was. Automatisch gesynchroniseerde bankrekeningen accepteren geen handmatige invoer meer — de bank is hun enige bron van waarheid.',
        tr: 'Manuel işlemler olgunlaştı: türü, karşı hesabı ve yinelenen gideri doğrudan formda seç, yanlışlıkla eklenen manuel işlemi sil. Otomatik eşitlenen banka hesapları artık manuel giriş kabul etmiyor — tek doğruluk kaynağı banka.',
      },
      {
        en: 'Financial accounts are yours to shape: rename any account, pick your own icon, and see exactly where its data comes from (manual, file import or open banking). Signing out of the apps works cleanly again.',
        nl: 'Financiële rekeningen zijn van jou: hernoem elke rekening, kies je eigen icoon en zie precies waar de gegevens vandaan komen (handmatig, bestandsimport of open banking). Uitloggen in de apps werkt weer netjes.',
        tr: 'Finansal hesaplar senin elinde: her hesabı yeniden adlandır, kendi simgeni seç ve verilerin tam olarak nereden geldiğini gör (manuel, dosya içe aktarma veya açık bankacılık). Uygulamalardan çıkış yeniden düzgün çalışıyor.',
      },
    ],
  },
  {
    version: '2.3.0',
    date: '2026-07-17',
    items: [
      {
        en: 'iOS stability: two startup crash sources in the app are fixed, and harmless "no connection" hiccups no longer count as errors. The encrypted database engine is now built into the apps for testing.',
        nl: 'iOS-stabiliteit: twee crashbronnen bij het opstarten van de app zijn verholpen, en onschuldige "geen verbinding"-haperingen tellen niet langer als fouten. De versleutelde database-engine zit nu ter test in de apps ingebouwd.',
        tr: 'iOS kararlılığı: uygulamadaki iki açılış çökme kaynağı düzeltildi ve zararsız "bağlantı yok" takılmaları artık hata sayılmıyor. Şifreli veritabanı motoru test için uygulamalara eklendi.',
      },
    ],
  },
  {
    version: '2.2.0',
    date: '2026-07-17',
    items: [
      {
        en: 'Under the hood: the entire local database now runs behind one storage layer — the groundwork for fully encrypted storage in the iOS and Android apps. Everything works exactly as before, just future-proof.',
        nl: 'Onder de motorkap: de hele lokale database draait nu achter één opslaglaag — het fundament voor volledig versleutelde opslag in de iOS- en Android-apps. Alles werkt precies zoals eerst, maar klaar voor de toekomst.',
        tr: 'Kaputun altında: tüm yerel veritabanı artık tek bir depolama katmanının arkasında çalışıyor — iOS ve Android uygulamalarında tamamen şifreli depolamanın temeli. Her şey eskisi gibi çalışıyor, sadece geleceğe hazır.',
      },
    ],
  },
  {
    version: '2.1.0',
    date: '2026-07-17',
    items: [
      {
        en: 'The review card got its final shape: the type sits on top with its own color, every category edits through one editor (add, remove or split right there), the "why this suggestion" hides behind a small ⓘ, and the queue now runs oldest-to-newest. Transaction types wear icons and colors everywhere.',
        nl: 'De beoordelingskaart kreeg zijn definitieve vorm: het type staat bovenaan met een eigen kleur, elke categorie bewerk je via één editor (toevoegen, verwijderen of splitsen ter plekke), het "waarom deze suggestie" zit achter een kleine ⓘ, en de wachtrij loopt nu van oud naar nieuw. Transactietypes dragen overal iconen en kleuren.',
        tr: 'İnceleme kartı son halini aldı: tür kendi rengiyle üstte, her kategori tek bir düzenleyiciden geçiyor (ekle, kaldır veya orada böl), "neden bu öneri" küçük bir ⓘ arkasında ve kuyruk artık eskiden yeniye akıyor. İşlem türleri her yerde simge ve renk taşıyor.',
      },
      {
        en: 'Changing a category from the transaction detail now offers to apply it to every other transaction of that merchant — reviewed ones included. Recurring cost logos fill their whole tile, and the bulk-review sheets grew taller with a richer read-only preview.',
        nl: 'Een categorie wijzigen vanuit de transactiedetails biedt nu aan die toe te passen op elke andere transactie van die winkel — ook beoordeelde. Logo\'s van terugkerende kosten vullen hun hele tegel, en de bulkbeoordelingsvellen werden hoger met een rijker alleen-lezen voorbeeld.',
        tr: 'İşlem detayından kategori değiştirmek artık o satıcının diğer tüm işlemlerine uygulamayı öneriyor — incelenmişler dahil. Yinelenen gider logoları karelerini tamamen dolduruyor ve toplu inceleme sayfaları daha uzun, daha zengin bir önizlemeyle geldi.',
      },
    ],
  },
  {
    version: '2.0.0',
    date: '2026-07-17',
    items: [
      {
        en: 'Counterparties got smarter: set one yourself when the bank left it empty (the account suggests the type — savings → saving, your credit card → transfer), and connecting a new account automatically links every old transaction that pointed at it.',
        nl: 'Tegenpartijen zijn slimmer: stel er zelf een in wanneer de bank het leeg liet (de rekening stelt het type voor — spaarrekening → sparen, je creditcard → overboeking), en een nieuwe rekening koppelen verbindt automatisch elke oude transactie die ernaar wees.',
        tr: 'Karşı taraflar akıllandı: banka boş bıraktığında kendin seç (hesap türü öneriyor — birikim → birikim, kredi kartın → transfer) ve yeni bir hesap bağlamak ona işaret eden tüm eski işlemleri otomatik bağlar.',
      },
      {
        en: 'Category names now stay tidy: no duplicate main categories, no subcategory that borrows a main\'s name, and no twins inside one parent — the same rules guard drag & drop. Account deletion moved into Global settings, safely away from Sign out.',
        nl: 'Categorienamen blijven netjes: geen dubbele hoofdcategorieën, geen subcategorie met de naam van een hoofdcategorie, en geen tweelingen binnen één hoofdcategorie — dezelfde regels gelden bij slepen. Account verwijderen verhuisde naar Algemene instellingen, veilig weg van Uitloggen.',
        tr: 'Kategori adları düzenli kalıyor: yinelenen ana kategori yok, ana kategori adını alan alt kategori yok, aynı ebeveynde ikiz yok — aynı kurallar sürüklemede de geçerli. Hesap silme, Çıkış yapmadan güvenle uzağa, Genel ayarlara taşındı.',
      },
      {
        en: 'Android fixes: the notification toggle no longer forgets itself after the app is closed, and the user guide opens properly in the app.',
        nl: 'Android-fixes: de meldingenschakelaar vergeet zichzelf niet meer na het sluiten van de app, en de gebruikersgids opent nu goed in de app.',
        tr: 'Android düzeltmeleri: bildirim anahtarı uygulama kapatıldıktan sonra artık kendini unutmuyor ve kullanım kılavuzu uygulamada düzgün açılıyor.',
      },
    ],
  },
  {
    version: '1.24.0',
    date: '2026-07-16',
    items: [
      {
        en: 'The Android/iOS apps feel more at home: long-press the app icon for Review or Transactions shortcuts, exports open the system share sheet (straight to Files or mail), a subtle haptic confirms each review, and tapping a notification lands you on the right screen.',
        nl: 'De Android/iOS-apps voelen meer thuis: houd het app-icoon ingedrukt voor Beoordelen- of Transacties-snelkoppelingen, exports openen het systeemdeelmenu (direct naar Bestanden of mail), een subtiele triltik bevestigt elke beoordeling, en een tik op een melding brengt je naar het juiste scherm.',
        tr: 'Android/iOS uygulamaları daha yerli hissettiriyor: uygulama simgesine uzun bas ve İncele veya İşlemler kısayollarını aç; dışa aktarmalar sistem paylaşım menüsünü açar (doğrudan Dosyalar veya e-posta), her incelemeyi hafif bir titreşim onaylar ve bildirime dokunmak seni doğru ekrana götürür.',
      },
    ],
  },
  {
    version: '1.23.0',
    date: '2026-07-16',
    items: [
      {
        en: 'Money you move between your own accounts — say, topping up your credit card — is recognized in review and pre-marked as a transfer instead of counting as spending. One tap opts out.',
        nl: 'Geld dat je tussen je eigen rekeningen verplaatst — bijvoorbeeld je creditcard aanvullen — wordt in review herkend en alvast als overboeking gemarkeerd in plaats van als uitgave geteld. Eén tik zet het terug.',
        tr: 'Kendi hesapların arasında taşıdığın para — örneğin kredi kartına yükleme — incelemede tanınır ve harcama sayılmak yerine transfer olarak önceden işaretlenir. Tek dokunuşla geri alınır.',
      },
      {
        en: 'Splits moved into the space settings where the rest of your tools live, and Home gained a Splits block showing your current split and who owes whom. Recurring and Portfolio now share the same big left-aligned header as Home.',
        nl: 'Splits verhuisde naar de space-instellingen bij je andere tools, en Start kreeg een Splits-blok met je huidige split en wie wie wat schuldig is. Terugkerend en Portfolio hebben nu dezelfde grote kop als Start.',
        tr: 'Bölüşmeler diğer araçlarının yanına, alan ayarlarına taşındı; Ana sayfaya mevcut bölüşmeni ve kimin kime borçlu olduğunu gösteren bir Bölüşmeler bloğu eklendi. Yinelenen ve Portföy artık Ana sayfayla aynı büyük başlığı kullanıyor.',
      },
    ],
  },
  {
    version: '1.22.0',
    date: '2026-07-16',
    items: [
      {
        en: 'The app lock in the Android/iOS apps now uses the real Face ID / fingerprint prompt from your device instead of the browser fallback. Your PIN keeps working everywhere.',
        nl: 'De app-vergrendeling in de Android/iOS-apps gebruikt nu de echte Face ID / vingerafdruk-prompt van je toestel in plaats van de browser-fallback. Je pincode blijft overal werken.',
        tr: 'Android/iOS uygulamalarındaki uygulama kilidi artık tarayıcı yedeği yerine cihazının gerçek Face ID / parmak izi istemini kullanıyor. PIN kodun her yerde çalışmaya devam ediyor.',
      },
    ],
  },
  {
    version: '1.21.0',
    date: '2026-07-16',
    items: [
      {
        en: 'Splits meet events: link a split to one of your own events and expenses you pick from your transactions join the event automatically. The event page shows "you\'re owed…" at a glance, and review recognizes a friend\'s repayment and offers to mark it as a transfer.',
        nl: 'Splits en gebeurtenissen: koppel een split aan een eigen gebeurtenis en uitgaven die je uit je transacties kiest gaan er automatisch bij. De gebeurtenispagina toont in één oogopslag "je krijgt…", en review herkent een terugbetaling van een vriend en biedt aan die als overboeking te markeren.',
        tr: 'Bölüşmeler etkinliklerle buluştu: bir bölüşmeyi kendi etkinliğine bağla; işlemlerinden seçtiğin harcamalar etkinliğe otomatik eklenir. Etkinlik sayfası "alacaklısın…" bilgisini tek bakışta gösterir; inceleme, arkadaşının geri ödemesini tanıyıp transfer olarak işaretlemeyi önerir.',
      },
    ],
  },
  {
    version: '1.20.0',
    date: '2026-07-16',
    items: [
      {
        en: 'Splits settle up: a Settle button next to "you owe…" records the payment in one tap, and the owner can close a finished split — locking it for everyone.',
        nl: 'Splits verrekenen: een Verreken-knop naast "jij bent … schuldig" legt de betaling in één tik vast, en de eigenaar kan een afgeronde split afsluiten — vergrendeld voor iedereen.',
        tr: 'Bölüşmelerde hesap kapama: "borçlusun…" satırındaki Öde düğmesi ödemeyi tek dokunuşla kaydeder; sahibi biten bölüşmeyi kapatabilir — herkes için kilitlenir.',
      },
    ],
  },
  {
    version: '1.19.0',
    date: '2026-07-16',
    items: [
      {
        en: 'Splits go social: invite anyone with one share link — no friendship needed. Joiners pick which of their own spaces the split attaches to, and members only ever see the split itself, never anyone\'s accounts or transactions. There\'s a short tour under Help & tutorials.',
        nl: 'Splits worden sociaal: nodig iedereen uit met één deellink — vriendschap niet nodig. Wie joint kiest aan welke eigen space de split wordt gekoppeld, en leden zien alleen de split zelf, nooit iemands rekeningen of transacties. Er staat een korte tour onder Help & tutorials.',
        tr: 'Bölüşmeler sosyalleşti: tek paylaşım bağlantısıyla herkesi davet et — arkadaşlık gerekmez. Katılanlar bölüşmenin kendi hangi alanına bağlanacağını seçer; üyeler yalnızca bölüşmeyi görür, kimsenin hesaplarını veya işlemlerini asla. Yardım ve eğitimler altında kısa bir tur var.',
      },
    ],
  },
  {
    version: '1.18.0',
    date: '2026-07-16',
    items: [
      {
        en: 'New: Splits — settle up with any group. Create a split under Settings → Splits, add who paid what (typed in, or picked straight from your own transactions), adjust shares when a split isn\'t fifty-fifty, and munni works out who owes whom with the fewest transfers. Inviting others is coming next.',
        nl: 'Nieuw: Splits — verreken met elke groep. Maak een split aan onder Instellingen → Splits, voeg toe wie wat betaalde (getypt of direct uit je eigen transacties gekozen), pas aandelen aan als het niet fifty-fifty is, en munni rekent uit wie wie wat schuldig is met zo min mogelijk overboekingen. Anderen uitnodigen volgt binnenkort.',
        tr: 'Yeni: Bölüşmeler — her grupla hesaplaş. Ayarlar → Bölüşmeler altında bir bölüşme oluştur, kimin ne ödediğini ekle (elle yaz veya doğrudan kendi işlemlerinden seç), eşit olmayan bölüşmelerde payları ayarla; munni en az transferle kimin kime ne borçlu olduğunu hesaplar. Başkalarını davet etme sırada.',
      },
    ],
  },
  {
    version: '1.17.0',
    date: '2026-07-16',
    items: [
      {
        en: 'You can now delete your account entirely — Settings → Delete account. Bank access is revoked at the provider, shared spaces stay intact for their members, and everything else is erased immediately.',
        nl: 'Je kunt je account nu volledig verwijderen — Instellingen → Account verwijderen. Banktoegang wordt bij de provider ingetrokken, gedeelde spaces blijven intact voor hun leden, en al het andere wordt direct gewist.',
        tr: 'Artık hesabını tamamen silebilirsin — Ayarlar → Hesabı sil. Banka erişimi sağlayıcıda iptal edilir, paylaşılan alanlar üyeleri için korunur ve geri kalan her şey anında silinir.',
      },
      {
        en: 'Behind the scenes: a redesigned operator console keeps an eye on bank-connection quotas and expiring consents, so syncs stay healthy.',
        nl: 'Achter de schermen: een vernieuwde beheerconsole bewaakt bankverbindingsquota en verlopende toestemmingen, zodat synchronisaties gezond blijven.',
        tr: 'Perde arkasında: yenilenen yönetim konsolu banka bağlantı kotalarını ve süresi dolan izinleri izliyor; senkronizasyonlar sağlıklı kalıyor.',
      },
    ],
  },
  {
    version: '1.15.0',
    date: '2026-07-16',
    items: [
      {
        en: 'The transaction type has its own row in the detail now — see it, tap it, change it (a mismatching category moves to Uncategorized for review).',
        nl: 'Het transactietype heeft nu een eigen regel in het detail — zie het, tik erop, wijzig het (een niet-passende categorie verhuist naar Niet gecategoriseerd ter controle).',
        tr: 'İşlem türünün artık detayda kendi satırı var — gör, dokun, değiştir (uymayan kategori incelenmek üzere Kategorisiz\'e taşınır).',
      },
      {
        en: 'The apps take real receipt photos with the camera, tell you right on Home when a newer version is in the store, and theme & language can follow your device.',
        nl: 'De apps maken nu echte bonnetjesfoto\'s met de camera, melden op Start wanneer er een nieuwere versie in de store staat, en thema & taal kunnen je toestel volgen.',
        tr: 'Uygulamalar artık kamerayla gerçek fiş fotoğrafı çekiyor, mağazada yeni sürüm olduğunda Ana sayfada söylüyor ve tema ile dil cihazını takip edebiliyor.',
      },
      {
        en: 'Raw bank data (like invoice numbers) sits in its own tidy "Bank details" block, and signing out of the apps returns you to the app instead of a browser error.',
        nl: 'Ruwe bankgegevens (zoals factuurnummers) staan in een eigen net "Bankgegevens"-blok, en uitloggen in de apps brengt je terug naar de app in plaats van een browserfout.',
        tr: 'Ham banka verileri (fatura numarası gibi) artık düzenli bir "Banka bilgileri" bloğunda ve uygulamalardan çıkış artık tarayıcı hatası yerine uygulamaya döndürüyor.',
      },
    ],
  },
  {
    version: '1.13.0',
    date: '2026-07-16',
    items: [
      {
        en: 'munni is now a real app: Android (Play internal testing) and iOS (TestFlight), with login, sync and push — and your data on the device is never wiped by the OS.',
        nl: 'munni is nu een echte app: Android (Play interne test) en iOS (TestFlight), met inloggen, sync en meldingen — en je gegevens op het toestel worden nooit meer door het OS gewist.',
        tr: 'munni artık gerçek bir uygulama: Android (Play dahili test) ve iOS (TestFlight); giriş, senkronizasyon ve bildirimlerle — cihazdaki verilerin artık işletim sistemi tarafından silinmiyor.',
      },
      {
        en: 'Reimbursements got honest: income can settle expenses too, and category totals now reflect what things really cost — budgets, trends and drill-downs all agree.',
        nl: 'Vergoedingen zijn nu eerlijk: inkomsten kunnen ook uitgaven vereffenen, en categorietotalen tonen wat dingen echt kostten — budgetten, trends en uitsplitsingen kloppen allemaal.',
        tr: 'Geri ödemeler dürüstleşti: gelirler de giderleri kapatabiliyor ve kategori toplamları artık gerçek maliyeti gösteriyor — bütçeler, eğilimler ve dökümler hepsi tutarlı.',
      },
      {
        en: 'Review, refined: long bank descriptions expand on tap, and "also apply to similar" opens a full list where every transaction shows its details.',
        nl: 'Beoordelen, verfijnd: lange bankomschrijvingen klappen uit bij een tik, en "ook toepassen op vergelijkbare" opent een volledige lijst waar elke transactie zijn details toont.',
        tr: 'İnceleme inceldi: uzun banka açıklamaları dokununca açılıyor; "benzerlerine de uygula" artık her işlemin detayını gösteren tam bir liste açıyor.',
      },
      {
        en: '"Safe to spend" shows its math as a colored bar — bills before payday, money already assigned, and what is truly free.',
        nl: '"Vrij te besteden" toont zijn rekensom als gekleurde balk — vaste lasten vóór betaaldag, al toegewezen geld, en wat echt vrij is.',
        tr: '"Harcanabilir" hesabını renkli bir çubukla gösteriyor — maaş öncesi faturalar, ayrılmış para ve gerçekten serbest olan.',
      },
      {
        en: 'Split transactions pick smarter icons, brand logos got bigger, the demo profile shows every feature in action, and munni speaks your device language on first launch.',
        nl: 'Gesplitste transacties kiezen slimmere iconen, merklogo\'s werden groter, het demoprofiel toont elke functie in actie, en munni spreekt bij de eerste start de taal van je toestel.',
        tr: 'Bölünmüş işlemler daha akıllı simgeler seçiyor, marka logoları büyüdü, demo profili her özelliği iş başında gösteriyor ve munni ilk açılışta cihazının dilini konuşuyor.',
      },
    ],
  },
  {
    version: '1.6.0',
    date: '2026-07-15',
    items: [
      {
        en: 'Trends: monthly bars per category, income vs expenses, and your net worth over time — under Settings → Trends, with an optional Home block.',
        nl: 'Trends: maandbalken per categorie, inkomsten vs uitgaven en je vermogen door de tijd — onder Instellingen → Trends, met een optioneel Start-blok.',
        tr: 'Eğilimler: kategori başına aylık çubuklar, gelir-gider karşılaştırması ve zaman içinde net varlığın — Ayarlar → Eğilimler altında, isteğe bağlı Ana ekran bloğuyla.',
      },
      {
        en: '"Safe to spend": Home can now tell you what is really free until payday — liquid balance minus upcoming fixed costs and allocation promises, with a transparent breakdown.',
        nl: '"Vrij te besteden": Start vertelt nu wat er echt vrij is tot je betaaldag — saldo minus komende vaste lasten en allocatiebeloften, met een transparante uitsplitsing.',
        tr: '"Harcanabilir": Ana ekran maaş gününe kadar gerçekte neyin serbest olduğunu söylüyor — bakiye eksi yaklaşan sabit giderler ve tahsisler, şeffaf dökümüyle.',
      },
      {
        en: 'Subscriptions show their yearly cost everywhere, and a sustained price change (hello, streaming services) badges itself with the damage per year.',
        nl: 'Abonnementen tonen overal hun jaarkosten, en een blijvende prijsverhoging (hallo, streamingdiensten) meldt zichzelf met de schade per jaar.',
        tr: 'Abonelikler her yerde yıllık maliyetini gösteriyor; kalıcı bir zam kendini yıllık etkisiyle birlikte rozetliyor.',
      },
      {
        en: 'Export your data: CSV (Excel-ready) or a JSON backup, straight from Global settings — everything stays on your device.',
        nl: 'Exporteer je gegevens: CSV (klaar voor Excel) of een JSON-back-up, rechtstreeks vanuit Algemene instellingen — alles blijft op je apparaat.',
        tr: 'Verilerini dışa aktar: CSV (Excel uyumlu) veya JSON yedeği, doğrudan Genel ayarlardan — her şey cihazında kalır.',
      },
    ],
  },
  {
    version: '1.5.0',
    date: '2026-07-15',
    items: [
      {
        en: 'New categories: parking, bikes, telecom, work lunches, apps & software, outdoor & nature, insurance, kids & clubs — and you can hide whole category groups per space from Manage categories.',
        nl: 'Nieuwe categorieën: parkeren, fiets, telecom, werklunch, apps & software, buiten & natuur, verzekering, kinderen & clubs — en hele categoriegroepen zijn per space te verbergen via Categorieën beheren.',
        tr: 'Yeni kategoriler: otopark, bisiklet, telekom, iş yemeği, uygulama & yazılım, doğa & açık hava, sigorta, çocuklar & kulüpler — ayrıca kategori gruplarını alan başına gizleyebilirsin.',
      },
      {
        en: 'Big screens got a real overhaul: a full-screen sign-in backdrop, denser transaction rows with the account visible, a focused review layout, and keyboard shortcuts (Enter confirms, arrows skip, Esc closes, / searches).',
        nl: 'Grote schermen kregen een echte opknapbeurt: inloggen met achtergrond over het hele scherm, compactere transactieregels met de rekening zichtbaar, een gefocuste beoordelingsweergave en sneltoetsen (Enter bevestigt, pijltjes slaan over, Esc sluit, / zoekt).',
        tr: 'Büyük ekranlar gerçek bir yenileme aldı: tam ekran giriş arka planı, hesabı görünen daha yoğun işlem satırları, odaklı inceleme düzeni ve klavye kısayolları (Enter onaylar, oklar atlar, Esc kapatır, / arar).',
      },
      {
        en: 'You can now leave a shared space from its settings — you immediately lose access to the accounts attached there. And every bank account shows when it last synced.',
        nl: 'Je kunt een gedeelde space nu verlaten via de instellingen — je verliest direct toegang tot de gekoppelde rekeningen. En elke bankrekening toont wanneer die voor het laatst is gesynct.',
        tr: 'Paylaşılan bir alandan artık ayarlarından ayrılabilirsin — oraya bağlı hesaplara erişimin anında kalkar. Ayrıca her banka hesabı en son ne zaman eşitlendiğini gösteriyor.',
      },
      {
        en: 'Reimbursements got smarter: link from the incoming payment too, amounts net out on both sides, and a fully-used refund files itself under Reimbursement.',
        nl: 'Terugbetalingen zijn slimmer: koppelen kan nu ook vanaf de inkomende betaling, bedragen worden aan beide kanten verrekend, en een volledig gebruikte terugbetaling zet zichzelf onder Terugbetaling.',
        tr: 'Geri ödemeler akıllandı: gelen ödemeden de bağlayabilirsin, tutarlar iki tarafta da netleşir ve tamamen kullanılmış bir iade kendini Geri ödeme kategorisine yazar.',
      },
      {
        en: 'Jumbo receipts: their servers block outside connections for now, and the app says so honestly instead of failing silently — photo receipts still work.',
        nl: 'Jumbo-bonnetjes: hun servers blokkeren nu externe verbindingen en de app zegt dat eerlijk in plaats van stil te falen — foto-bonnetjes werken gewoon.',
        tr: 'Jumbo fişleri: sunucuları şu an dış bağlantıları engelliyor ve uygulama bunu sessizce hata vermek yerine dürüstçe söylüyor — fotoğraf fişleri çalışmaya devam ediyor.',
      },
    ],
  },
  {
    version: '1.4.0',
    date: '2026-07-14',
    items: [
      {
        en: 'Portfolio has its own tab, and the Home blocks follow a new order — long-press-free reordering stays in Customize Home.',
        nl: 'Portefeuille heeft een eigen tab en de blokken op Start volgen een nieuwe volgorde — herschikken kan nog steeds via Start aanpassen.',
        tr: 'Portföy artık kendi sekmesinde ve Ana ekran blokları yeni bir sırada — yeniden sıralama Ana ekranı özelleştir bölümünde.',
      },
      {
        en: 'Reviewing is calmer: everything you pick stays a draft until you hit Confirm, splits clear on tap, and the full bank description is one tap away.',
        nl: 'Beoordelen is rustiger: alles wat je kiest blijft een concept tot je op Bevestigen tikt, splitsingen wissen bij aantikken en de volledige omschrijving is één tik weg.',
        tr: 'İnceleme daha sakin: seçtiklerin Onayla diyene kadar taslak kalır, bölüşümler dokununca temizlenir ve tam açıklama tek dokunuş uzakta.',
      },
      {
        en: 'Receipts got their own home: grouped by store, searchable by item or amount, and store connections can be shared per space.',
        nl: 'Bonnetjes hebben een eigen plek: gegroepeerd per winkel, doorzoekbaar op artikel of bedrag, en winkelkoppelingen zijn per space te delen.',
        tr: 'Fişlerin artık kendi yeri var: mağazaya göre gruplu, ürüne veya tutara göre aranabilir; mağaza bağlantıları alan başına paylaşılabilir.',
      },
      {
        en: 'Banks can sync more than once a day, reserved card payments show up with a badge, and PayPal connections work now.',
        nl: 'Banken kunnen vaker dan één keer per dag synchroniseren, gereserveerde betalingen krijgen een badge en PayPal-koppelingen werken nu.',
        tr: 'Bankalar günde birden çok kez eşitlenebilir, rezerve ödemeler rozetle görünür ve PayPal bağlantıları artık çalışıyor.',
      },
    ],
  },
  {
    version: '1.3.0',
    date: '2026-07-10',
    items: [
      {
        en: 'The transaction list and its detail sit side by side on wide screens.',
        nl: 'De transactielijst en het detail staan naast elkaar op brede schermen.',
        tr: 'Geniş ekranlarda işlem listesi ve detayı yan yana durur.',
      },
      {
        en: 'Settings split into space-scoped and global sections.',
        nl: 'Instellingen zijn gesplitst in space-gebonden en algemene onderdelen.',
        tr: 'Ayarlar alana özgü ve genel bölümlere ayrıldı.',
      },
    ],
  },
];

const SEEN_KEY = WHATS_NEW_SEEN_KEY;

export const latestWhatsNewVersion = (): string | undefined => WHATS_NEW[0]?.version;

export function useWhatsNewUnseen(): boolean {
  const { store } = useData();
  const seen = useQuery(store, async () => (await store.metaGet(SEEN_KEY)) ?? null, []);
  if (seen === undefined) return false; // still loading — don't flash
  const latest = latestWhatsNewVersion();
  return !!latest && seen?.value !== latest;
}

export function useMarkWhatsNewSeen(): () => void {
  const { store } = useData();
  return () => {
    const latest = latestWhatsNewVersion();
    if (latest) void store.metaPut(SEEN_KEY, latest);
  };
}
