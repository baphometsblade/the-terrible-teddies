// Every bear's own move, on top of the word it already carries. Keyed by card
// id: the player's bears, Chuck's crew and Door-Staff Donna. moves.js reads the
// row, moveWords.js writes its rules out of the row, and `line` is the joke. The
// joke never states a rule, so a number can be tuned without rewriting it.
//
// A row is one of three things:
//   a number   might (+attack), pack (+attack for each other bear), tough (less
//              taken from each swing), versus (+damage to some bears, `vs`)
//   a trigger  `on` a moment, `if` something holds, `do` one or two effects
//   a press    `cost` energy, `do` one or two effects, once a turn (or `once`
//              for once a fight)
//
// A fight that has been played is walked again against this table, so once a row
// has shipped its rules do not change in place: see moveBook.test.js. The names
// and the lines can be reworded any time.
//
// The bears kept clean on purpose have clean moves: 3, 8, 19, 90, 91,
// hd-lap and ck-rita.
export const BEAR_MOVES = {
  // The regulars
  1: { name: 'Starts It', on: 'arrive', do: [['dmg', 1, 'weakest']], line: 'Nobody saw who threw it. Everybody saw who finished in the car park.' },
  2: { name: 'Marks His Territory', on: 'swing', do: [['pump', 1, 'self']], max: 2, line: 'The jukebox, the pool table and your good shoes. He is only getting started.' },
  3: { name: 'Double or Nothing', cost: 1, do: [['surge', 2, 'self']], line: 'He has already bet his own name. He is looking at yours.' },
  4: { name: 'One for the Window', on: 'kill', do: [['again']], line: 'The honeymoon suite did not ban him for noise. It was stamina.' },
  5: { name: 'Names Names', cost: 1, do: [['sap', 1, 'strongest']], line: 'One at a time, slowly, like a stripper with a grudge.' },
  6: { name: 'Reads You for Filth', on: 'hit', do: [['sap', 1, 'them']], line: 'She did your mother, your haircut and your stamina in one breath.' },
  7: { name: 'Back in the Hamper', cost: 2, do: [['hide']], line: 'You know he is in there. You have started folding things slowly.' },
  8: { name: 'Sleeper Hold', cost: 2, do: [['sit', 'weakest']], line: 'Count to ten. Nobody has got past six.' },
  9: { name: 'Sharp Goodbye', on: 'fall', do: [['dmg', 1, 'weakest']], line: 'One quick prick and he is gone. It is not the first complaint of that kind.' },
  10: { name: 'Lets It Out', cost: 2, do: [['dmg', 1, 'all']], line: 'Breathe in, breathe out, and point it away from the good sofa.' },
  11: { name: 'From the Hedge', on: 'dusk', do: [['mend', 1, 'friends']], line: 'Hot soup, loud encouragement, and both paws where the judge can see them.' },
  12: { name: 'Two Scoops', cost: 2, do: [['surge', 3, 'self']], line: 'One for the arms, one for the sock. The veins arrive first.' },
  13: { name: 'Dropped in Company', on: 'arrive', do: [['dmg', 1, 'all'], ['dmg', 2, 'face']], line: 'Said it at the altar. Said it again at midnight, four times, through the wall.' },
  14: { name: 'By the Hour', on: 'dusk', do: [['dmg', 2, 'face']], line: 'Sheets are extra. He knocks at fifty minutes so that everyone can finish.' },
  15: { name: 'Second Set of Books', cost: 2, do: [['draw', 1]], line: 'Two ledgers, three wives, and only one of them itemised.' },
  16: { name: 'Wins Back a Room', on: 'swing', do: [['heal', 1]], line: 'One room of the estate at a time. He is starting with the one with the mirrors.' },
  17: { name: 'Muscle Memory', on: 'hit', do: [['dmg', 2, 'them']], line: 'He does not remember you. He remembers the position.' },
  18: { name: 'What He Did on Leave', cost: 2, do: [['dmg', 1, 'all']], line: 'Two nurses, a trombonist and a borrowed tank. The tank never recovered.' },
  19: { name: 'Loose Thread', on: 'dusk', do: [['dmg', 1, 'weakest']], line: 'He only ever pulls the one. It is always the right one.' },
  20: { name: 'An Offer', cost: 3, do: [['sit', 'strongest']], line: 'You are asked to kiss the ring. It is not on his hand.' },
  21: { name: 'Smells Like Victory', on: 'arrive', do: [['dmg', 1, 'all']], line: 'Victory, gin, and at least two other people\'s aftershave.' },
  22: { name: 'Do Not Disturb', on: 'hit', do: [['dmg', 1, 'them']], line: 'The sign is on the door. The sock is on the handle. The rest is on you.' },
  23: { name: 'Breakfast in Bed', on: 'dusk', if: 'idle', do: [['heal', 2]], line: 'Toast, juice and May. Nobody has touched the toast since nine.' },
  24: { name: 'Stands to Attention', on: 'friendIn', do: [['pump', 1, 'self']], max: 2, line: 'He has company now. It would be kinder not to look down.' },
  25: { name: 'Bites Her Lip', cost: 1, do: [['surge', 2, 'best']], line: 'Her own, to begin with. She has been round the table twice since.' },
  26: { name: 'Cold Hands', on: 'swing', do: [['sap', 1, 'them']], line: 'She cannot see a thing, and she is being very thorough about it.' },
  27: { name: 'Right Floor, Wrong Bed', on: 'kill', do: [['dmg', 2, 'weakest']], line: 'Different room, different couple. They have asked him to stay.' },
  50: { name: 'The Smell Stays', on: 'fall', do: [['sap', 1, 'all']], line: 'He has gone. The tub is still warm, and those were never bubbles.' },
  51: { name: 'Not Catching', on: 'hit', do: [['dmg', 1, 'them']], line: 'He says it before he says hello. He has had it printed on the pants.' },
  52: { name: 'Third Beer', cost: 1, do: [['pump', 1, 'self']], max: 2, line: 'This is the one where she takes your husband upstairs to finish the match.' },
  53: { name: 'No Expiry Date', on: 'arrive', do: [['draw', 1]], line: 'He used it at the strip club. They honoured it, barely.' },
  54: { name: 'Will Not Let Go', cost: 2, do: [['sit', 'weakest']], line: 'He shook her hand on Tuesday. They have had to get married.' },
  55: { name: 'Stubs It Out', on: 'hit', do: [['dmg', 1, 'them']], line: 'As a rule she uses the headboard. One husband asked her to use him.' },
  56: { name: 'Arms Folded', tough: 1, line: 'You can push. Plenty have. He quite likes it.' },
  57: { name: 'Down in One', on: 'kill', do: [['heal', 2], ['pump', 1, 'self']], max: 2, line: 'No fuss, no napkin, and she winks at the barman after.' },
  58: { name: 'Pass the Bucket', cost: 1, do: [['surge', 1, 'friends']], line: 'It goes round the cell mouth to mouth. The bucket is only there for show.' },
  59: { name: 'It Never Comes Out', on: 'swing', do: [['sap', 1, 'them']], line: 'Your wife will find it in August, and she will know the brand.' },
  60: { name: 'Salt, Lick, Lime', on: 'dusk', do: [['heal', 1]], line: 'Then again, lower. The lime is mostly for show.' },
  61: { name: 'Slap and Tell', cost: 2, do: [['dmg', 2, 'strongest']], line: 'It was all on the wire. The jury has asked for the slapping again, slower.' },
  62: { name: 'Lights Another', on: 'kill', do: [['again']], line: 'Off the end of the last one. He is the same with wives.' },
  63: { name: 'Posts Bail', on: 'friendOut', do: [['draw', 1]], line: 'She has bailed out half this room. The other half asked to stay cuffed.' },
  64: { name: 'At Ease', cost: 1, do: [['mend', 2, 'worst']], line: 'Shoulders down, trousers optional. The whole tribunal took the option.' },
  65: { name: 'Instalments', on: 'face', do: [['cut', 1]], line: 'Every Thursday, same time, same van. Your mother has started baking.' },
  66: { name: 'Kisses It Better', cost: 2, do: [['mend', 2, 'all']], line: 'Wherever it hurts. There is a queue, and most of them are lying.' },
  67: { name: 'Hears Confession', on: 'dusk', do: [['mend', 2, 'worst']], line: 'Leave nothing out. He will ask you to repeat the middle bit.' },
  68: { name: 'Burning Sensation', on: 'fall', do: [['dmg', 1, 'all']], line: 'The clinic has his picture up. It is a very good picture.' },
  69: { name: 'Moves In Behind You', cost: 1, do: [['sit', 'weakest']], line: 'Budge up a bit. That was two streets, and he is only halfway in.' },
  80: { name: 'Leaves Smiling', on: 'fall', do: [['heal', 2]], line: 'He went the way he comes. Quickly, and thanking everybody.' },
  81: { name: 'Wrong Shoes', tough: 1, if: 'whole', line: 'Take them off, then. Keep going. She will say when.' },
  82: { name: 'Three Strong Seconds', cost: 1, once: true, do: [['surge', 3, 'self']], line: 'He would like it known that they were very strong.' },
  83: { name: 'Checks the Drawer', cost: 2, do: [['draw', 1]], line: 'You are in there twice. Once for volume, and once for finding God at two.' },
  84: { name: 'The Full Song', cost: 2, do: [['sit', 'strongest']], line: 'He cannot stand up just now. Give him a minute, and a cushion.' },
  85: { name: 'Behind the Wall', on: 'kill', do: [['hide']], line: 'A knock, a pause, and a five-star review.' },
  86: { name: 'Pineapple', on: 'hit', do: [['sap', 1, 'them']], line: 'She said it, so you stop. Lovely manners. She may let you start again.' },
  87: { name: 'Keys in the Bowl', on: 'friendIn', do: [['pump', 1, 'self']], max: 3, line: 'Another couple, another set. He is hoping for the estate car.' },
  88: { name: 'Stopped Reading It', cost: 1, do: [['pump', 1, 'best']], line: 'Page one is drinks. Page two is Destiny, by the half hour, with extras.' },
  89: { name: 'You Will Do', might: 3, if: 'low', line: 'One shoe, no wallet, that shirt. She has kept worse up until noon.' },
  90: { name: 'Shows Them the Ropes', on: 'friendIn', do: [['pump', 1, 'them'], ['pad', 1, 'them']], line: 'They come in green. They leave with a pension and a good coat.' },
  91: { name: 'Collar Up', cost: 1, do: [['hide']], line: 'Big sunglasses, side streets, no eye contact. You did not see her.' },
  92: { name: 'They Had Seconds', on: 'arrive', do: [['sap', 1, 'all']], line: 'There is no pulp in the recipe. Three of them asked for extra pulp.' },
  93: { name: 'Two Aspirin', on: 'friendOut', do: [['heal', 2], ['pad', 1, 'self']], line: 'One for the head, and one for whoever that is.' },
  94: { name: 'Left on Read', on: 'dusk', if: 'idle', do: [['pump', 1, 'self']], max: 3, line: 'Ignoring her makes it worse. Then, around two, it makes it much better.' },
  95: { name: 'Knocks First', on: 'arrive', do: [['heal', 2], ['draw', 1]], line: 'Nobody admitted to ordering the whipped cream. Nobody sent it back.' },
  96: { name: 'Out Before the Kettle', on: 'swing', do: [['hide']], line: 'The water had not boiled. She had, twice.' },
  97: { name: 'Reclines the Seat', on: 'arrive', do: [['dmg', 1, 'strongest'], ['surge', 2, 'self']], line: 'There is a lever for it. You found the other one first, and he let you.' },
  98: { name: 'Back in the Saddle', on: 'kill', do: [['again'], ['heal', 2]], line: 'She got down, had a drink, and asked whose turn it was to be the horse.' },
  99: { name: 'Breaks the Bed', on: 'arrive', do: [['dmg', 1, 'all'], ['surge', 1, 'self']], line: 'The slats went first, then the legs, then yours.' },

  // Hens and Dancers
  'hd-sash': { name: 'Keeps the Sash', on: 'fall', do: [['draw', 1]], line: 'It says BRIDE. It has said that on eleven women and a DJ.' },
  'hd-veil': { name: 'The Hotel Bill', cost: 1, once: true, do: [['cut', 2]], line: 'Two films, one robe, and a line that just says "chandelier".' },
  'hd-chorus': { name: 'Louder, Together', pack: 1, line: 'Room 12 sent up a complaint. Room 14 sent up champagne.' },
  'hd-shot': { name: 'Body Shot', on: 'swing', do: [['heal', 1], ['sap', 1, 'them']], line: 'Salt off the collarbone, lime out of the teeth, next.' },
  'hd-lap': { name: 'Comes Back Round', on: 'hit', do: [['dmg', 1, 'them']], line: 'The swing goes out. The swing comes back. So, briefly, does lunch.' },
  'hd-bree': { name: 'Gives a Speech', cost: 1, do: [['surge', 1, 'friends']], line: 'It opens with how they met. It closes with his tan lines, from memory.' },
  'hd-honour': { name: 'Holds Everyone\'s Hair', on: 'arrive', do: [['pad', 2, 'friends']], line: 'And their bags, and their secrets, and for one long minute the best man.' },
  'hd-petra': { name: 'Private Room', cost: 2, do: [['sit', 'weakest']], line: 'Ten minutes, no phones. He came out a different religion.' },
  'hd-bride': { name: 'It Is Her Day', on: 'friendOut', do: [['pump', 1, 'self']], max: 3, line: 'Another bridesmaid down. That leaves more ushers for her, and she has a list.' },
  'hd-luxe': { name: 'Throws It Back', on: 'hit', do: [['dmg', 1, 'them']], line: 'They threw their underwear. She returned it, harder, with notes.' },

  // Lock-In
  'lo-velvet-rope': { name: 'Lets One In', on: 'friendIn', do: [['pad', 1, 'self']], line: 'One at a time. Clothes optional, shoes compulsory.' },
  'lo-two-for-one': { name: 'Second Pair of Hands', on: 'swing', if: 'company', do: [['dmg', 1, 'weakest']], line: 'One pours. The other one is not telling you where it has been.' },
  'lo-last-pour': { name: 'Shaken Hard', cost: 1, do: [['surge', 2, 'self']], line: 'Both hands, over the shoulder, until something fizzes.' },
  'lo-on-the-house': { name: 'Stay for Another', on: 'dusk', if: 'company', do: [['heal', 2]], line: 'The drink is free. What it leads to is itemised.' },
  'lo-firm-hand': { name: 'Works Out the Knot', cost: 2, do: [['dmg', 2, 'weakest']], line: 'He found the knot. Lower down he found another, and that was not a knot.' },
  'lo-sorry-mate': { name: 'By the Belt', on: 'arrive', do: [['dmg', 2, 'strongest']], line: 'You will want the belt back. He has a drawer of them, labelled.' },
  'lo-lights-down': { name: 'Take Me to the Leader', on: 'arrive', do: [['sit', 'strongest']], line: 'They had eight arms between them. By four, they were asking for a break.' },
  'lo-cut-the-line': { name: 'Loves a Big One', versus: 3, vs: 'bigger', line: 'He has taken off his watch. He only takes it off for the big ones.' },
  'lo-still-standing': { name: 'Second Wind', might: 2, if: 'hurt', line: 'And a third, upstairs. They have sent down for sheets.' },
  'lo-owners-round': { name: 'The Good Towels', on: 'dawn', do: [['mend', 1, 'all'], ['heal', 1]], line: 'He only brings them out for people he expects to need them.' },

  // The Morning After
  'ma-1': { name: 'Nothing to Declare', on: 'face', do: [['draw', 1]], line: 'She opened the coat. Customs waved her through, then asked her to go round again.' },
  'ma-2': { name: 'Seen 3:02 am', on: 'arrive', do: [['cut', 1]], line: 'He is typing. He has stopped. He has put the phone down to use both hands.' },
  'ma-3': { name: 'Still Slippery', tough: 1, if: 'hurt', line: 'Four people have tried to get hold of him. All four are licking their fingers.' },
  'ma-4': { name: 'Keeps the Meter On', on: 'kill', do: [['heal', 2]], line: 'The driver was told five minutes. It was four, and then it was four again.' },
  'ma-5': { name: 'The Whole Skewer', cost: 2, do: [['dmg', 1, 'all']], line: 'He turns it slowly. Conversation stops.' },
  'ma-6': { name: 'Bottomless', on: 'dawn', do: [['mend', 1, 'self'], ['heal', 1]], line: 'The mimosas are. So, it turns out, is everyone at the table.' },
  'ma-7': { name: 'Leaves a Warm Patch', on: 'fall', do: [['heal', 4]], line: 'You will roll into it at six and think of her.' },

  // Behind the bar
  'ck-tabitha': { name: 'Your Round Again', cost: 2, do: [['cut', 2]], line: 'She has written it on your thigh, so you will not lose it.' },
  'ck-chuck': { name: 'The Look', cost: 2, do: [['sit', 'strongest']], line: 'Big men have sat down for less. One of them proposed.' },
  'ck-offduty': { name: 'I Will Have That', on: 'arrive', do: [['sap', 2, 'strongest']], line: 'The bottle, the glass and, if you ask him nicely, the seat on your lap.' },
  'ck-rita': { name: 'Same Stool', tough: 1, line: 'It has her shape in it now. They have both been reupholstered.' },
  'ck-closing': { name: 'Last One Standing', on: 'dusk', if: 'quiet', do: [['dmg', 2, 'face']], line: 'Nobody left but you, him and the good rug.' },

  // The office party
  'xm-desk': { name: 'Working Late', cost: 1, do: [['pump', 1, 'self']], max: 2, line: 'The boss says she is very thorough. The boss is saying it in a high voice.' },
  'xm-reply': { name: 'With Attachments', cost: 2, once: true, do: [['dmg', 1, 'all']], line: 'She sent a second email to apologise. She attached it to that one as well.' },
  'xm-ozzy': { name: 'Full Colour', on: 'kill', do: [['pump', 1, 'self']], max: 3, line: 'Facilities took it down. Payroll had already had it laminated.' },
  'xm-holly': { name: 'There Is a Form', on: 'arrive', do: [['cut', 1]], line: 'She has asked you to sign the bottom. She has not handed you the form yet.' },
  'xm-nog': { name: 'Thicker Than It Looks', tough: 1, line: 'You will need a spoon. After that you will need a lie-down.' },
  'xm-elf': { name: 'Second Verse', on: 'dusk', do: [['sap', 1, 'strongest']], line: 'Something comes off every verse. Somehow this one was yours.' },
  'xm-secret': { name: 'For Your Neck', cost: 2, do: [['mend', 3, 'worst']], line: 'It has nine speeds. The neck only needs one.' },
  'xm-mistletoe': { name: 'With Tongue', on: 'swing', do: [['sit', 'them']], line: 'Eleven seconds. Accounts started a slow clap.' },
  'xm-list': { name: 'Crosses You Off', on: 'friendOut', do: [['dmg', 2, 'face']], line: 'You were on the good side until Tuesday. She has photographs of Tuesday.' },
  'xm-santa': { name: 'Empties the Sack', cost: 3, do: [['dmg', 2, 'all']], line: 'There is plenty for everyone. The front row has been issued with ponchos.' },

  // The first legacy wave
  'lg-butler': { name: 'Warms the Oil', on: 'dawn', do: [['mend', 1, 'all']], line: 'He asks no questions. His hands have already had the answer.' },
  'lg-duke': { name: 'Eighth Course', on: 'dusk', do: [['heal', 1], ['mend', 1, 'self']], line: 'Served on the Duchess, with a very small fork.' },
  'lg-bodyguard': { name: 'Thank You, Harder', on: 'hit', do: [['pump', 1, 'self']], max: 3, line: 'He counts them out loud. He is hoping for a big number.' },
  'lg-knight': { name: 'Lance First', on: 'arrive', do: [['surge', 2, 'self']], line: 'He shouted something in Latin. It meant exactly what you think.' },
  'lg-consort': { name: 'Stays the Night', cost: 2, do: [['heal', 3], ['pad', 1, 'self']], line: 'The meter is running. So is the bath.' },
  'lg-lord': { name: 'Does Not Get Up', on: 'dusk', if: 'idle', do: [['dmg', 1, 'all']], line: 'He points at somebody. It is done to them at length. They send a card.' },
  'lg-wretch': { name: 'Right in Your Ear', cost: 1, do: [['sap', 1, 'strongest']], line: 'It was anatomical, it was about you, and you have dropped your glass.' },
  'lg-dominator': { name: 'Say Please', cost: 2, do: [['sap', 1, 'all']], line: 'You said it. You said it beautifully. Again, and from the floor.' },

  // Chuck's crew
  101: { name: 'Takes the Couch', on: 'arrive', do: [['sap', 1, 'strongest']], line: 'With both of you still on it. He said not to stop on his account.' },
  102: { name: 'Four Percent a Week', cost: 2, do: [['cut', 1]], line: 'It goes up every Friday. So, your wife mentions, does he.' },
  103: { name: 'Booby-Trapped', on: 'fall', do: [['dmg', 1, 'weakest']], line: 'The tripwire is fishing line. The boobies are a calendar.' },
  104: { name: 'Likes It', might: 1, if: 'hurt', line: 'That was a giggle. The second one was not a giggle.' },
  105: { name: 'Nurses It', on: 'dusk', do: [['mend', 1, 'self']], line: 'Small sips, eyes closed, and a low hum. The barmaid remembers the hum.' },
  106: { name: 'Late Fee', on: 'dawn', do: [['dmg', 1, 'face']], line: 'He heard you come in late. Then he heard you come again, and charged for both.' },
  108: { name: 'Clause Six', on: 'swing', do: [['sap', 1, 'them']], line: 'Both parties to remain on top at all times. Nobody has managed it.' },
  109: { name: 'Stamps Your Hand', on: 'friendIn', do: [['pad', 1, 'them']], line: 'Your hand, your neck, and anywhere else you hold out.' },
};
