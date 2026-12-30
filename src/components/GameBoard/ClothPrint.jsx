// The house's small print, on the two bare ends of a wide cloth: a chip each,
// lettered round the edge the way a card table's odds are. A joke in the
// upholstery and nothing more, so it is hidden from a screen reader, and where
// the rows and the centre line leave no room beside them it is not drawn.
const PRINT = [
  'Dealer must stand until seventeen shots',
  'Insurance does not cover lost stuffing',
];
// Half of the centre line: the plaque, and the momentum meter out past it.
const CENTRE_LINE = 300;

const Chip = ({ id, text }) => (
  <svg viewBox="0 0 200 200" className="cloth-chip">
    <defs><path id={id} d="M100 100m-74 0a74 74 0 1 1 148 0a74 74 0 1 1 -148 0" /></defs>
    <circle cx="100" cy="100" r="96" />
    <circle cx="100" cy="100" r="58" />
    <text textLength="448" lengthAdjust="spacing"><textPath href={`#${id}`}>{`${text.toUpperCase()} ★ `}</textPath></text>
    {/* A bear, from the front, in as few lines as say it. */}
    <g className="cloth-bear">
      <circle cx="78" cy="78" r="13" />
      <circle cx="122" cy="78" r="13" />
      <circle cx="100" cy="102" r="33" />
      <ellipse cx="100" cy="114" rx="14" ry="10" />
      <path d="M84 92l9 9m0-9l-9 9M112 96a4 4 0 1 0 .1 0" />
    </g>
  </svg>
);

const ClothPrint = ({ geom }) => {
  if (!geom) return null;
  const bare = geom.width / 2 - Math.max(CENTRE_LINE, geom.rowW / 2 + 14);
  const size = Math.min(230, bare - 20, geom.height * 0.5);
  if (size < 130) return null;
  const middle = (geom.centre.top + geom.centre.bottom) / 2;
  return PRINT.map((text, i) => (
    <div
      key={text}
      aria-hidden="true"
      className="cloth-print"
      style={{
        width: size,
        height: size,
        top: middle - size / 2,
        [i ? 'right' : 'left']: (bare - size) / 2,
      }}
    >
      <Chip id={`cloth-${i}`} text={text} />
    </div>
  ));
};

export default ClothPrint;
