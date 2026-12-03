type Name = keyof typeof paths;
const paths = {
  plus: ["M12 5v14M5 12h14"],
  arrow: ["M5 12h14", "m13 6 6 6-6 6"],
  back: ["m15 5-7 7 7 7"],
  send: ["M12 19V5", "m6 11 6-6 6 6"],
  restart: ["M4 12a8 8 0 1 0 2.4-5.7", "M4 4v4.5h4.5"],
  chevron: ["m6 9 6 6 6-6"],
};
export default function Icon({ name }: { name: Name }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
