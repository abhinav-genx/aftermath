import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // AfterMath lives in a sub-folder of another project; pin the workspace root here.
  turbopack: {
    root: path.resolve(__dirname),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  devIndicators: false,
  outputFileTracingRoot: path.resolve(__dirname),
  // PowerPoint export runs server-side with pptxgenjs (Node APIs); keep it out of the bundle
  serverExternalPackages: ["pptxgenjs", "@resvg/resvg-js"],
};

export default nextConfig;
