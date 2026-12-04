export const BACKDROP_POSITION = { x: 0.5, y: 0.6 };
const EDGE = 14;

export type Box = { width: number; height: number };

export function placeSpot(
  point: { x: number; y: number },
  frame: Box,
  image: Box,
  position = BACKDROP_POSITION,
) {
  const scale = Math.max(frame.width / image.width, frame.height / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  const rawLeft = (frame.width - width) * position.x + (point.x / 100) * width;
  const rawTop = (frame.height - height) * position.y + (point.y / 100) * height;
  const clamp = (value: number, max: number) =>
    Math.min(Math.max(value, EDGE), max - EDGE);
  const left = clamp(rawLeft, frame.width);
  const top = clamp(rawTop, frame.height);
  return {
    left,
    top,
    clipped: left !== rawLeft || top !== rawTop,
    end: left > frame.width * 0.6,
  };
}
