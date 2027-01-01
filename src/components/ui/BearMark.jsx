// A drawn bear, used wherever a teddy emoji used to stand in: the loader, a
// missing portrait, the setup screen. One mark, so those places cannot drift
// back to a platform emoji.
const BearMark = ({ className = 'h-8 w-8' }) => (
  <svg
    viewBox="0 0 64 64"
    className={className}
    aria-hidden="true"
    focusable="false"
  >
    <circle cx="18" cy="18" r="10" fill="currentColor" opacity="0.9" />
    <circle cx="46" cy="18" r="10" fill="currentColor" opacity="0.9" />
    <circle cx="18" cy="18" r="5" fill="#1a1410" opacity="0.45" />
    <circle cx="46" cy="18" r="5" fill="#1a1410" opacity="0.45" />
    <ellipse cx="32" cy="36" rx="20" ry="18" fill="currentColor" />
    <ellipse cx="32" cy="42" rx="9" ry="7" fill="#1a1410" opacity="0.28" />
    <circle cx="25" cy="34" r="2.4" fill="#1a1410" />
    <circle cx="39" cy="34" r="2.4" fill="#1a1410" />
    <ellipse cx="32" cy="40" rx="3.2" ry="2.2" fill="#1a1410" />
  </svg>
);

export default BearMark;
