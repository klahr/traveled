// Ambient type for bundled *.geo.json imports. Kept intentionally loose so the
// TypeScript compiler doesn't infer a giant literal type from the ~250 KB file
// (which is what `resolveJsonModule` would do). Vite bundles the JSON at build
// time; this only supplies the shape we rely on.
declare module "*.geo.json" {
  const value: {
    type: string;
    features: Array<{
      type: string;
      properties: { iso: string };
      geometry: unknown;
    }>;
  };
  export default value;
}
