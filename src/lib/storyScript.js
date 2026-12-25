// What the Back Room reads out: the prose round each chapter, by chapter id.
// storyCampaign.js holds the rules and the opening and closing lines, and the
// store loads it; this file is long and only the Back Room needs it.
//
// The plot, for whoever adds to it. You came in to use the toilet. The sign on
// the door says back in five minutes and is dated 1979. You have lost your
// belt, and so has everybody else. The house red comes from the back and tastes
// of plum. The key from the lock-in fits the toilet door, and behind it Pierre
// has been making the house red in the bowl, with the regulars' belts holding
// the lid down. Every chapter leaves something the last one picks up.
//
//   regular  the card whose picture hangs over the chapter
//   part     what that regular does here, under the name (PART_MAX)
//   tease    what a shut chapter says (TEASE_MAX); the first is never shut
//   scene    the chapter itself, read while it is in play (PASSAGE_MAX)
//   told     one line for each beat, said once the beat is met (TOLD_MAX)
//   after    what happens once it is closed (PASSAGE_MAX)
//
// The House voice throughout: deadpan, no exclamation marks. What a beat asks
// for and what a chapter pays are never in here.

export const PART_MAX = 36;
export const TEASE_MAX = 90;
export const PASSAGE_MAX = 330;
export const TOLD_MAX = 105;

const page = (row) => Object.freeze({ ...row, told: Object.freeze(row.told) });

export const STORY_SCRIPT = Object.freeze({
  story_first_round: page({
    regular: 56,
    part: 'On the door. Briefly, on you.',
    tease: null,
    scene: 'The toilet is for customers, said Bruno, so you bought a drink. Then he wanted to see the receipt. It was in your hand, and you both let him look everywhere else first. The sign on the toilet door says back in five minutes. It is dated 1979.',
    told: {
      win: 'You put someone on the floor. He asked for your number from down there.',
      nights: 'Three fights and a glass of house red. It tastes of plum and of somebody you used to know.',
      cards: 'Fifteen went home with you. The bed held. The neighbours wrote.',
    },
    after: 'She also said the plumber is on his way. Bruno laughed until he had to sit down on someone. You still need to go, and your trousers are being held up by good manners.',
  }),
  story_lock_in: page({
    regular: 98,
    part: 'Spins the bottle. Fixed the table.',
    tease: 'Somebody is bolting the door from the inside. Finish your drink first.',
    scene: 'Rita lines them up, knocks them back and spins the empty with the confidence of a woman who has sanded one leg of the table. It lands on you. Truth, dare or trousers. You ask who has your belt, and the whole room finds something to look at.',
    told: {
      wins: 'Eight wins. Rita moved her chair closer after each one. You are sharing it now.',
      level: 'They have given you a nickname. It is anatomical, and it is generous.',
      damage: 'The table gave out at one-ninety. You finished the job against the wall.',
    },
    after: 'Nobody will say what it opens. It is not the front door, the till or the handcuffs, and you checked the handcuffs thoroughly. Keep it warm, says Rita. You ask about the toilet. She spins the bottle again.',
  }),
  story_chucks_crew: page({
    regular: 'ck-chuck',
    part: 'Pours. Watches you swallow.',
    tease: 'Chuck only pours for regulars. You are one when he stops pretending to charge you.',
    scene: 'The house red comes up from the back in a bucket, and Chuck will not say from where. Plum on the nose. Something personal on the finish. He watches you get it down and asks how it was. He always asks how it was.',
    told: {
      crew: 'You took one of his home. He has asked for details, and then for a diagram.',
      wins: 'Twelve wins. He has started letting you finish first.',
      level: 'You get the good glass now. There is only the one lipstick on it.',
    },
    after: 'From up there you can see the whole bar. Nine stools, nine regulars, everybody very relaxed about the waist. Not one of them is wearing a belt.',
  }),
  story_missing_belt: page({
    regular: 5,
    part: 'Tells you everything. Itemised.',
    tease: 'Nobody in here is wearing a belt. Somebody in here knows why.',
    scene: 'One drink buys a name. Two buys a position. Stitches has already given up the priest, the postman and both halves of a marriage, and you only asked him the time. He says your belt went round the room before it went round the back.',
    told: {
      wins: 'Fifty wins. He talks faster the closer you stand.',
      cards: 'Twenty-eight witnesses. None of them remember a belt. Three remember the buckle, and where it was cold.',
      packs: 'Ten packs, opened in front of everybody. He has made a note of your technique.',
    },
    after: 'He does the speech for you from memory, with hands. It is moving. It is also forty minutes long, and most of it is about her ankles. You ask whether you at least got to use the toilet. He closes the notebook.',
  }),
  story_velvet_curtain: page({
    regular: 'hd-petra',
    part: 'Charges by the song.',
    tease: 'Behind the curtain you pay by the song. Somebody has put an opera on.',
    scene: 'Petra remembers you. You tipped, you wept, and you asked her to look after your belt as if it were your own. She has looked after it round her waist, round a chair and round a man from the council, who said thank you.',
    told: {
      wins: 'Sixty-five wins. She has stopped charging you for the small talk.',
      streak: 'Four in a row and no lie-down. She has put the good lamp on.',
      healing: 'A hundred and fifty put back in you. She has warm hands and a laminated price list.',
    },
    after: 'He won it with a pair of queens, and then he won the queens. Petra gives you a garter as change. Wear it when you see him, she says. It helps him concentrate.',
  }),
  story_slow_confession: page({
    regular: 67,
    part: 'Hears it all. Asks for it again.',
    tease: 'The priest will hear you now. Start at the belt and work down.',
    scene: 'You confess to the belt, the garter and most of Thursday. He would like to go back over Thursday. The whiskey is his. The congregation gets the house red, and even he pulls a face at the hint of porcelain. He came in here in 1979, on his way to a wedding, to use the toilet.',
    told: {
      wins: 'Eighty wins. For your penance he wants it again, from the top, slower.',
      nightly: 'Same box, two nights running. The queue outside has started bringing cushions.',
      level: 'Level nine. He has run out of commandments and is making up his own.',
    },
    after: 'He gave your belt up for the good of the house. They all gave theirs up. It is behind the one door in the building with a lock on it. You fetch out the key from where you have been keeping it. He looks at the key, then at where it came from, and crosses himself twice.',
  }),
  story_closing_time: page({
    regular: 'ck-closing',
    part: 'Rings the bell. Wants the key.',
    tease: 'Chuck would like a word about that key. He has taken his rings off.',
    scene: 'Nobody opens that door, he says. Not since 1979, not for a plumber, not for a priest with a wedding at four. He undoes a button for every reason. He has run out of buttons and he still has reasons.',
    told: {
      wins: 'A hundred wins. He has carved it into the bar beside a drawing of you. It is not to scale.',
      damage: 'Three thousand damage. The furniture has asked to be on top for a while.',
      stars: 'Three gold stars, licked and applied in person. Nobody will show you where.',
    },
    after: 'The bar goes quiet. Rita turns the bottle until it points at the door. Bruno unhooks the sign and holds it like a hat. The priest takes your glass and lifts it to the light, and then he puts it down again. The key goes in first time. You would like that on the record.',
  }),
  story_out_of_order: page({
    regular: 58,
    part: 'Occupied since 1979.',
    tease: 'One door, one key. You have needed to go since the first round.',
    scene: 'His name is Pierre. He is wearing a beret and stirring. Nine belts are buckled end to end to hold the lid down, because the stuff gets lively in its second month. Yours is at the front, taking most of the strain. He says it has excellent tension, and that you may take that however you like.',
    told: {
      wins: 'A hundred and twenty wins. They do not cheer any more. They just start undressing.',
      level: 'Level ten. Your name is on the wall in here now, with a number and a star rating.',
    },
    after: 'Plum, regret and porcelain. Everybody knew. Everybody came in to go, found it occupied, and stayed for a glass while they waited. You buckle your belt back where it was, one notch tighter, and order the usual. There is a hedge outside. There was always a hedge.',
  }),
});

/** What the room says about the story as a whole, by where it has got to. */
export const STORY_LINES = Object.freeze({
  /** The hero's status when the chapter in play can be closed. */
  ready: 'Everybody is waiting for you to finish.',
  /** Said once every chapter is closed. */
  done: 'That is the whole story. The toilet is still occupied.',
  /** On a chapter that is shut: what opens it, and what it will ask for. */
  shut: (name) => `Opens when you close ${name}.`,
  wants: 'It will want all of this, and what you have done already counts.',
});

export const scriptFor = (id) => STORY_SCRIPT[id] || null;
