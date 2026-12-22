// One line under every card's picture, in the Collection's card detail: what the
// house would write on the gallery label. The card's own `description` is about
// the bear; this is about the picture, and it is the joke the picture does not
// tell by itself. The art stays clean (a boozy, silly or chaotic scene) and the
// caption is what makes it dirty, so a new picture needs a new line here.
//
// The house's voice: deadpan, no exclamation marks. pictureCaptions.test.js
// holds every card in the catalog to one, inside the slot and never repeated.
// Keyed by card id. Imported by the Collection only, so it stays off the boot path.
import { PICTURE_OUT_CAPTION, pictureIsOut } from './picturesOut';

export const CAPTION_MAX = 90;

export const PICTURE_CAPTIONS = Object.freeze({
  // Core and night-shift cards
  1: 'He told the bar stools he’d blow them all. They assumed he was flirting.', // Shitstarter Ted
  2: 'He eats out five nights a week. The pizza is for afterwards.', // Feral Tim
  3: 'This is the polite one. The rest of the sticker sheet is kept behind the bar.', // Fluffy McFuckface
  4: 'The leg goes up this high on request. His ex-wives say nothing else did.', // Bar-Fight Barry
  5: 'Good cop, bad cop, and a third cop who turned out to be very good indeed.', // Stitches the Snitch
  6: 'Karaoke, technically. Track four is her ex’s browser history, read with feeling.', // Shit-Talk Sally
  7: 'Somebody is watching him back. It’s the most action either of them has had.', // Peeping Pete
  8: 'The mask stays on. His wife has asked. His other wife has asked.', // Chokehold Cuddles
  9: 'A popular tattoo. Usually lower back, usually Thursday, usually regretted by Friday.', // Shiv-in-a-Pillow
  10: 'Tantric session four. He was told to hold it for an hour. He got to six minutes.', // Anger-Management Gus
  11: 'Fifty feet, measured daily. It’s the only length he has ever been honest about.', // Restraining-Order Randy
  12: 'The seam that burst was the arm. Everyone was watching a different seam.', // 'Roid-Rage Reggie
  13: 'Half a ton between his thighs and he still says he’s had bigger.', // The F-Bomb
  14: 'Thread count, eight hundred. Body count, not in front of the tenants.', // Slumlord Cotton
  15: 'The shredder takes ten at once and never jams. He has already proposed.', // Tax-Fraud Teddy
  16: 'The wig is powdered. So was the lap dancer. So, shortly after, was the butler.', // Lord Fluffington, Disgraced
  17: 'Fell asleep holding his horn. The embroiderer was asked to leave it in.', // Blackout Bjorn
  18: 'One medal is for valour. The other is from a landlady in Calais, for stamina.', // Grandpa Warcrimes
  19: 'Nobody has ever complained about his service. Nobody has said anything after it.', // The Seam Reaper
  20: 'Blown up by mouth. He won’t say whose, and he won’t stop smiling.', // The Godfluffer
  21: 'Been in the bush three weeks. Refuses rescue. Says it’s finally warming to him.', // Fluffpocalypse Now
  30: 'You can see the trap. You can also see down the robe. Take your time.', // Honey Trap
  31: 'The cuffs were his idea. The cactus was hers. The safe word is aloe.', // Hug With Consequences
  32: 'The fuse is still burning. He’s already finished and asking how it was.', // Premature Detonation
  33: '‘Grip both handles and hold on.’ He has been told that before, by professionals.', // Full Metal Buttons
  34: 'The honeymoon suite’s chair. It holds on tighter than either newlywed did.', // Cuddle Homicide
  40: 'The nurse isn’t a nurse. The wink was extra. The cash says he’s been before.', // Emergency Fluff Job
  41: 'He winks at everyone. It’s how he got the job, the flat and the rash.', // Honey on the Rocks
  42: 'The ring has come off. So, this week, has almost everything else.', // Bloodshot Button Eyes
  43: 'Rubber gloves, a funnel and no names. He has paid more than this for less.', // Back-Alley Surgery
  44: 'Coach said to leave it all out there. Kevin misunderstood and was arrested.', // Profanity Pep Talk
  45: 'The tie started the night on the bedpost. The confetti was for finishing.', // Fluffing Bender
  46: 'The cucumbers are for the eyes. The clinic has had to put up a sign.', // The Full Refluff
  47: 'The two under the pool table are also on their knees. Different service.', // Last Call Blessing
  50: 'Clothing optional. Tetanus isn’t. The fishbone is what’s left of his last date.', // Dumpster Dave
  51: 'Ten sore spots, ten blank labels. The clinic would like the names filled in.', // Mange Marvin
  52: 'Church picnic. She has already sat on the potato salad and two of the deacons.', // Two-Beer Tina
  53: 'Buy one, get one free. His wife met the free one at the till.', // Coupon Carl
  54: 'It’s honey. The bee has tasted it and would like that in writing.', // Sticky Mickey
  55: 'She fell asleep mid-cigarette, mid-marriage and, on one occasion, mid-husband.', // Ashtray Annie
  56: 'The clipboard is blank. It’s there so nobody looks lower.', // Bouncer Bruno
  57: 'The hair isn’t hers. One judge has recognised it and withdrawn from the panel.', // Hairball Harriet
  58: 'Full-bodied, a bit salty, hard to swallow. He says the wine isn’t bad either.', // Prison-Wine Pierre
  59: '‘Turn your head and cough,’ said the doctor. The doctor now also sparkles.', // Glitter Lungs
  60: 'He’s not wearing any trousers. The bartender found out with the straw.', // Beargaritaville
  61: 'The groom got it on the one cheek. The best man got both, and said thank you.', // Snitchslap Sue
  62: 'The pressure gauge reads zero. This is the cigarette after.', // Chainsmoke Chad
  63: 'The badge came off with his shirt. She’s keeping the badge.', // Bail-Money Bonnie
  64: 'He salutes at everything. It’s why the tribunal had to keep adjourning.', // Sgt. Snuggles, Dishonorable
  65: 'You owe him four hundred, plus interest, plus what you said about the fucking hat.', // The Debt Collector
  66: 'The rolling pin was a wedding present. It has outlasted and outperformed the husband.', // Mama Mauls
  67: 'The hat is a double. When it comes off, the collar goes next, and then the cassock.', // Whiskey Priest
  68: 'The sceptre is a plunger. The duchess says it’s the only thing of his with any grip.', // Duke of Dumpsterfire
  69: 'Two hundred feet tall. Dating’s fine. It’s the condoms that need planning permission.', // Big Spoon, Last Warning
  70: 'There’s always one hard one. He finds it the way he finds them all, with his mouth.', // Glass in the Gummy Bears
  71: 'The sign went down first. It’s that sort of bar.', // Wet Floor, No Sign
  72: 'There’s a whole hen night down there. He’s been winched out twice and asked to go back.', // Loaded Claw Machine
  73: 'He was the stripper. He’d got as far as ‘good evening, ladies’.', // Last Call Stampede
  74: 'Team-building day. He’s regional manager, and this is the tamest of the photos.', // The Ol' Honey Bucket
  75: 'The sock is on the lamp because the door handle was already taken.', // Hair of the Bear
  76: 'Little ones add up. He’s told women that for years, and now he’s told the minibar.', // Minibar Raid
  77: '‘Wrong chat’ is also how he met his second wife.', // The Group Chat Leaks
  78: 'The holy water was off. This is a pilsner. He has already asked to be saved again.', // Bar-Top Baptism
  79: 'Pawnshop counter. He’s sat on it naked and asked what he’d fetch. They said a tenner.', // Suspicious Brownies
  80: 'The shadow is bigger, meaner and better in bed. His wife asks for it by name.', // Nightcap Ned
  81: 'It’s all one rope. Pull the wrong end and she’ll break your wrist.', // Velvet Rope Vicky
  82: 'That’s the face he makes. Yes, then as well.', // Whiskey-Sour Walt
  83: 'The bible is hollow because she cut out everything after ‘thou shalt not’.', // Motel-Bible Mara
  84: 'The ribbon is his bill. It went round twice. He barely managed once.', // Lap-Dance Lila
  85: 'Drawn to scale. He asked them to check the scale. Twice.', // Glory-Hole Gus
  86: 'The sign is blank. She likes you to come up with your own word.', // Safe-Word Sandy
  87: 'The third setting is ‘fast’. He asked if there was a fourth. He always does.', // Afterparty Andre
  88: 'It isn’t the length of the receipt. It’s how many people say they’ve handled it.', // Open-Tab Omar
  89: 'House lights on, stools up, one in each paw. She’s never once finished before closing.', // Last-Call Lana
  90: 'She’s not hiding. The gazelles are forty, divorced and know exactly where she drinks.', // Cougar Carol
  91: 'Her divorce party. It started Friday. This is Sunday, and the kebab is the rebound.', // Walk of Shame
  92: 'The ladle is in his hand. The punch is still being stirred.', // Spiked Punchbowl
  93: 'The pill is the size of the mistake. The mistake is still in the shower.', // The Morning After
  94: 'The phone is a boot. It only rings after midnight, and it’s never about shoes.', // Booty Call
  95: 'Room twelve asked to be turned down, then tied up. The towel swan has the key.', // Room Service
  96: 'The stopwatch is hers. The personal best is his, and he isn’t proud of it.', // Quickie Quinn
  97: 'The handbrake has seen things. The handbrake has been several of them.', // Backseat Benny
  98: 'Seven down and the hat stays on. She rides at dawn, or when the barman gets off.', // Last-Round Rita
  99: 'The sheets were already knotted. He just had to untie the bedposts.', // One-Night Otto
  22: 'It isn’t his cereal. It isn’t his kitchen. He is about to meet the husband.', // Hungover Hank
  23: 'She waved to the window cleaner. He has now done that pane eleven times.', // Morning-After May
  24: 'Made entirely of beads. He’d rather not say where he keeps the rest.', // Smitten Sid
  25: 'She did that with her grip. Every man at the bar has crossed his legs.', // Crush Cora
  26: 'It’s paint. It’s mostly paint. Under the black light it’s a confession.', // Blackout Bea
  27: 'He glows when the lights go off. It has ended three affairs and one burglary.', // Lights-Out Lou
  // Hen Do Havoc
  'hd-sash': 'A streaker with a sash is technically dressed. The referee wants a closer look.', // Sash-Snatch Sue
  'hd-veil': 'The key is to 412. The groom is in 308. She can count.', // Veil of Bad Ideas
  'hd-chorus': 'Legs up, no knickers budget. The front row is full of accountants.', // Chorus of Yes
  'hd-shot': 'Most of it missed. Four bridesmaids have offered to clean her up, none with a towel.', // Shot-Glass Shannon
  'hd-lap': 'Fifty-one, twice divorced. The swing was in the settlement.', // Lap-Line Lola
  'hd-bree': 'She caught the bouquet. She also caught the groom’s eye, belt and brother.', // Bridesmaid Bree
  'hd-honour': 'Fully glazed, wipes clean, and face down by nine. The tile is nice too.', // Maid of Honour
  'hd-petra': 'The rule is no touching. The rule is for you. She wrote it.', // Private-Dance Petra
  'hd-bride': 'She wore white. The vicar coughed. Three of the ushers had to sit down.', // The Bride Says So
  'hd-luxe': 'The jacket came off in the first verse. There are eleven verses.', // Last-Dance Luxe
  // Last Orders
  'lo-velvet-rope': 'The view through the hole. She says you’re smaller than you sounded.', // Velvet Rope Vera
  'lo-two-for-one': 'One in each hand and neither spilling. It’s why she gets invited to couples’ nights.', // Two-for-One Tess
  'lo-last-pour': 'One knee down, wrist loose, and the whole back row goes down for her at once.', // Last Pour Lola
  'lo-on-the-house': 'On the house, literally. Ask her about ‘on the bins’ and ‘on the bonnet’.', // On the House Hope
  'lo-firm-hand': 'Batteries not included. He finds that hurtful. He has never needed them.', // Firm Hand Frankie
  'lo-sorry-mate': 'He has offered to pull the spines out one by one. With his teeth, if it helps.', // Sorry Mate Mack
  'lo-lights-down': 'They came forty light years for this. Most of the front row came sooner.', // Lights-Down Dana
  'lo-cut-the-line': 'He also does handcuffs, at short notice, for couples who lost the key.', // Cut-the-Line Cole
  'lo-still-standing': 'Four flat out and seeing stars. The ones from upstairs look much the same.', // Still Standing Sal
  'lo-owners-round': 'The chair is white leather. It squeaks. The staff have learned to knock.', // The Owner's Round
  // Morning After
  'ma-1': 'The sun’s up and the milkman waved. The milkman has seen all of it before.', // Heels-in-Hand Holly
  'ma-2': 'The light is from the phone. The buzzing isn’t.', // Sent-at-3am Tess
  'ma-3': 'Eight inches, warm, and it doesn’t ask how he’s feeling. He’s in love.', // Sauce-Stain Sam
  'ma-4': 'The other shoe is holding a hotel door open. She may go back for the shoe.', // Cab-of-Shame Cara
  'ma-5': 'The museum shows this side. The other side is by appointment, and fully booked.', // Kebab Aristotle
  'ma-6': 'She’s not asleep. She’s avoiding the waiter. And the other waiter.', // Blackout Brunch
  'ma-7': 'Still steaming. One pearl earring on, the other last seen on the plumber.', // Still-Warm Stella
  'ma-8': 'He asked for honest feedback on the photo.', // Read Receipt
  'ma-9': 'The barmaid is a poodle. He has been finding her hair in his bed since Sunday.', // Hair of the Dog
  'ma-10': 'Draft three had a diagram. It’s now a paper plane, and it’s heading next door.', // The Unsent Thread
  // Chuck’s crew
  'ck-tabitha': 'Made of rolled paper. She comes undone if you know where to pull.', // Tabitha
  'ck-cut-off': 'He cut it dead with her hand still on it. She says it’s exactly like being married.', // You're Cut Off
  'ck-chuck': 'Oil on canvas. He brought the oil. The canvas was the painter’s idea.', // Chuck
  'ck-offduty': 'The splash was the lifeguard. Chuck had just uncrossed his legs.', // Off-Duty Chuck
  'ck-on-the-tab': 'She says separate bills. The receipt says they shared a starter, a main and a taxi.', // On the Tab
  'ck-top-up': 'The rubber ring isn’t for the pool. It’s for sitting down after one of his top-ups.', // Top-Up
  'ck-last-orders': 'Two of them have had him against the ropes. Only one of them wore gloves.', // Last Orders
  'ck-quiet-word': 'Someone kissed the microphone. Someone always does. This one bites.', // The Quiet Word
  'ck-rita': 'Stitched for her seventieth. Three ex-husbands chipped in, mostly out of fear.', // Regular Rita
  'ck-closing': 'Two hands on the bell end. The whole bar finishes when he says so.', // Closing-Time Chuck
  // The Naughty List
  'xm-desk': 'Security footage, 2 a.m. The guard has put her up for employee of the month. Twice.', // Under-Desk Uma
  'xm-reply': 'First time accounts has seen her face. The attachment was cropped at the neck.', // Reply-All Rita
  'xm-ozzy': 'Covered in grapes from the ears down. He recommends the low-hanging fruit.', // Open-Bar Ozzy
  'xm-holly': 'The form has one question, and it’s ‘how many times’.', // HR Holly
  'xm-nog': 'Always serve from the edge. He gets very excited if you stir near the middle.', // Eggnog Eddie
  'xm-elf': 'Punch card in his teeth, costume on the hook. The socks are extra.', // Clocked-Out Elf
  'xm-secret': 'The detective has studied the package from every angle. He’d like another hour alone.', // Secret Santa Stan
  'xm-mistletoe': 'He asked for one on each cheek. That’s the top two done.', // Mistletoe Mandy
  'xm-list': 'The scroll is one man’s December. She has asked him to attend in person.', // The Naughty List
  'xm-santa': 'The sack’s still full. He says he’s been saving it since last Christmas.', // Sleazy Santa
  // The legacy wave
  'lg-cuddle': 'Exhibit C. Customs opened every seam and found a smaller, angrier bear inside.', // Counterfeit Cuddle
  'lg-betrayal': 'Two blades, one chair and no witnesses. The throw has asked for both their numbers.', // Sudden Betrayal
  'lg-butler': 'The candles aren’t for dinner. He’ll ask how hot, how slow and whose chest.', // Butler Bear
  'lg-duke': 'Table for one. The other four are under the cloth, seeing to the second course.', // Debaucherous Duke
  'lg-bodyguard': 'The chain was a condition of the job. It was his condition. He keeps the spare key.', // Fluffy Bodyguard
  'lg-knight': 'That isn’t the lance. He turned it himself, sanded it twice and brought his own oil.', // Knight of the Boudoir
  'lg-consort': 'The jacket stays on. The trousers were never booked. The bag is charged separately.', // The Consort
  'lg-lord': 'The painter begged him to put something on. He chose the necklace.', // Lord of Indulgence
  'lg-wretch': 'Strip poker. He lost the shirt on the first hand and has been losing on purpose since.', // Whispering Wretch
  'lg-stiff': 'The ice is fake. So is the confidence. Both wear off at about the same time.', // A Stiff Drink
  'lg-remark': 'The nib is tiny. It’s what she wrote about his that ended the marriage.', // A Pointed Remark
  'lg-hush': 'All in coins, and all still warm. The bank hasn’t asked where the dancer kept them.', // Hush Money
  'lg-dominator': 'Velvet shows every handprint. That’s how he keeps count.', // Velvet Dominator
});

/** The line under a card's picture, or '' for a card with none. */
export const pictureCaption = (card) => {
  const line = PICTURE_CAPTIONS[card?.id] || '';
  // A card whose picture is away keeps its line here for the new one. The slot
  // must not joke about something the player cannot see.
  return line && pictureIsOut(card.id) ? PICTURE_OUT_CAPTION : line;
};
