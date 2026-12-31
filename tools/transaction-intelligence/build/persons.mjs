/**
 * Given names met in the countries munni's knowledge covers, in folded letters. A name that is also an everyday word or
 * mostly a business ("max", "rose", "can") is left out on purpose.
 */
const GIVEN_NAMES = new Set(
  `aad abdullah abdul adam adriaan ahmed ahmet ajda albert alex alexander alexandra ali alice alina amber amir amy an andre andrea andreas anja anke ann anna anne annemarie annette annie anouk anton antoine antoinette arda arie arjan arjen arnold arthur astrid ayhan ayla ayse aysegul aysel
  baran barbara bart bas bastiaan ben benjamin berat berend bernard bernd bert bianca birgit bob boris bram brigitte bruno burak burcu
  carla carolien caroline catharina cees cem cemal charlotte chris christa christian christiaan christina christine christoph claire claudia cor corrie cornelis cynthia
  daan daniel danielle david deborah dennis derya dick diana diederik dieter dilek dirk dominique dorien ebru eddy edwin ela elena elias elif elise elisabeth elizabeth ellen els emine emily emma emre enes erdal erdem eren eric erik ernst erol esra esther eva evelien evelyn eylul
  fabian fatih fatima fatma femke ferdi ferdinand fleur floor floris frank franciscus frans franz fred frederik friedrich frits furkan
  gabriel gerard gerda gerrit gert gijs gokhan gonul guido gul gulsen gunter guus hakan halil hanna hannah hannes hans harm harrie harry hasan hatice heidi heike hein heinrich heinz helena helga helmut hendrik henk henny henri hilde hilal hugo huseyin
  ibrahim ilse inge ingrid irene irina isabel isabelle ismail ivo jaap jack jacob jacobus jacqueline jacques jan jana jane janneke jannie jasmijn jasper jean jeanette jeffrey jelle jennifer jeroen jesse jessica jim joachim joanna job jochem joep johan johanna johannes john jolanda jonas jonathan joost joris jos josef josephine joyce juan judith julia julian jurgen justin
  kadir karel karen karim karin karl katharina katja kees kemal kerem kevin kim klaas klaus koen koray kubra kurt lars laura laurens lea leen lena leon leonie leyla lies liesbeth lieke linda lisa lisanne loes lotte louis louise luc lucas lucia luuk lynn
  maarten madelon manfred manon marc marcel margaret margriet maria marianne marie marieke marijke marina mario marjan marjolein mark marko markus marleen marloes martha martijn martin martina mary mathias mats matthias matthijs maurice maurits mehmet melanie melek melis merel mert merve michael michel michelle michiel mieke miriam mirjam mohamed mohammed monique moritz muhammed murat mustafa
  nadia nancy natalie nathalie nazli neslihan nico nicolaas nicole niek niels nienke nihat nina noah norbert nuray nuri olaf oliver omar omer onur oscar osman otto ozan ozge ozlem
  pascal patricia patrick paul paula paulien pauline peter petra philip philipp philippe piet pieter pim pinar rachel ralf ramazan raymond rebecca recep reinhard remco renate rene rianne richard rick rob robbert robert robin roel roelof rolf ronald ruben rudolf ruth ruud
  sabine said salih sander sandra sanne sara sarah sascha saskia sebastian sebastiaan selim selin sema serkan sevgi sezen sibel silke silvia simon simone sinan sjaak sjoerd sofie sophie stefan stefanie stephan steven suleyman sultan sunny susan susanne suzanne sven sylvia
  tamara tanja tarik tatjana teun theo theodoor thijs thomas thorsten tijs tim timo tineke tobias tolga tom tommy trudy tugba tuncay ufuk ugur ulrich umit umut ursula uwe
  valerie vera veronique victor victoria vincent volkan walter wendy werner wesley wessel wiebe wilhelm willem william willy wim wolfgang wouter yannick yasemin yasin yavuz yunus yusuf yvette yvonne zehra zeki zeynep`
    .split(/\s+/),
);

/** words that say a name belongs to a business; the trade words of `knowledge/terms/` are added to them */
const BUSINESS_WORDS = new Set(
  `academie academy agency airlines apotheek apotheke autobedrijf automotive baby bank bar bank bazaar beauty bed beds bistro boutique brasserie brothers brood cafe casa catering center centre centrum charge city clinic club coffee collection company concept consulting cosmetics dental design diner donuts drinks eczane eczanesi eis electronics energie energy express fashion fietsen finance fit fitness food foods foundation fresh garage garden garten gmbh grill group groep gym haar hair haus holding home hospital hotel hotels hotpot house huis ice insurance international jewellers jewelry juwelier kapsalon kids kitchen kliniek lab line living lounge magazine makelaars market markt mode moda mobile motors muzik nails network nutrition online optical optiek optik original outlet parfumerie parking partners pharmacy pizza pizzeria restaurant restoran salon school schuhe schoenen service services shoes shop shops slagerij society solutions sons spa sport sports stiftung stichting store stores studio style supermarkt supply systems taxi team tech theater tours travel verzekeringen wear winkel wonen world`
    .split(/\s+/),
);

const NAME_PART = /^[\p{L}'’.-]+$/u;

/** the ways a name looks like a private person's, in words for the one who reads the refusal; null when it does not */
export function personIn(name, { foldLetters, namesOnePerson }, tradeWords = new Set()) {
  const plain = foldLetters(name).trim();
  if (namesOnePerson(name)) return 'it starts with a title or initials';
  const turned = /^\p{L}[\p{L}' -]*(?:,| \/) ?(\p{L}+)$/u.exec(plain);
  if (turned && GIVEN_NAMES.has(turned[1])) return 'it reads "surname, given name"';
  const parts = plain.split(/\s+/);
  const [given, ...rest] = parts;
  if (!GIVEN_NAMES.has(given.split('-')[0]) || parts.length > 5) return null;
  if (!rest.every((part) => NAME_PART.test(part) && !BUSINESS_WORDS.has(part) && !tradeWords.has(part))) return null;
  return rest.length === 0 ? 'it is a given name and nothing else' : 'it is a given name followed by what may be a surname';
}

/** a name that is one given name says nothing about a business when a payment carries it */
export const isGivenName = (key) => GIVEN_NAMES.has(key);
