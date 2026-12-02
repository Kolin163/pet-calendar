import { build } from "esbuild";

const appsScriptUrl = "https://script.google.com/macros/s/AKfycbzHEtFbPBd9LBd6GOAdceJmp_b_Z4E7uISiPXaB3y_J1V_wEOnZDMgVbFo7XaSF_ZSS-A/exec";

await build({
  entryPoints: ["src/app.jsx"],
  outfile: "app.js",
  bundle: true,
  minify: true,
  legalComments: "eof",
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    PET_CALENDAR_APPS_SCRIPT_URL: JSON.stringify(appsScriptUrl),
  },
});
