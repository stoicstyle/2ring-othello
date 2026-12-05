import ReactDOM from "react-dom/client";
import "@fontsource/nunito/latin-400.css";
import "@fontsource/nunito/latin-700.css";
import "@fontsource/nunito/latin-800.css";
import "@fontsource/fredoka/latin-600.css";
import { configureGameAudio } from "./lib/gameAudio";
import { setSeatToken } from "./lib/multiplayer";
import { consumeLaunch } from "./webmcp/launch";
import Shell from "./Shell";
import "./shell.css";

const launch = consumeLaunch(window, setSeatToken);
// Muted unless ?sound=on. The upstream sound preference is never read.
configureGameAudio(launch.sound, "zen");
ReactDOM.createRoot(document.getElementById("root")!).render(<Shell launch={launch} />);
