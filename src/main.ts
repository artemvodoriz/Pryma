import "./styles/main.css";
import pkg from "../package.json";
import moduleConfig from "../pryma.modules.json";
import { attachHubDiagnostics, detachHubDiagnostics, initDiagnostics, PrymaHub } from "./core";
import { ColorModule } from "./modules/color";
import { CropModule } from "./modules/crop";
import { CropZonesModule } from "./modules/crop-zones";
import { DebugModule } from "./modules/debug";
import { DynamicPaletteModule } from "./modules/dynamic-palette";
import { ExportModule } from "./modules/export";
import { FileModule } from "./modules/file";
import { GalleryModule } from "./modules/gallery";
import { HistoryModule } from "./modules/history";
import { ImportModule } from "./modules/import";
import { PsdImportModule } from "./modules/psd-import";
import { LayersModule } from "./modules/layers";
import { PreviewModule } from "./modules/preview";
import { RefBoardModule } from "./modules/refboard";
import { RulersModule } from "./modules/rulers";
import { SmartObjectModule } from "./modules/smart-object";
import { SymmetryModule } from "./modules/symmetry";
import { TextModule } from "./modules/text";
import { TimelineModule } from "./modules/timeline";
import { ToolsModule } from "./modules/tools";
import { TransformModule } from "./modules/transform";
import { UpdaterModule } from "./modules/updater";
import { ViewportModule } from "./modules/viewport";

async function bootstrap(): Promise<void> {
  initDiagnostics(pkg.version);
  const appRoot = document.getElementById("app");
  if (!appRoot) {
    throw new Error("Root #app element not found");
  }

  const hub = new PrymaHub(appRoot);
  hub.registry.register(new FileModule());
  hub.registry.register(new ImportModule());
  hub.registry.register(new PsdImportModule());
  hub.registry.register(new GalleryModule());
  hub.registry.register(new ViewportModule());
  hub.registry.register(new RulersModule());
  hub.registry.register(new ToolsModule());
  hub.registry.register(new CropModule());
  hub.registry.register(new TransformModule());
  hub.registry.register(new ColorModule());
  hub.registry.register(new DynamicPaletteModule());
  hub.registry.register(new LayersModule());
  hub.registry.register(new SmartObjectModule());
  hub.registry.register(new RefBoardModule());
  hub.registry.register(new SymmetryModule());
  hub.registry.register(new TextModule());
  hub.registry.register(new CropZonesModule());
  hub.registry.register(new ExportModule());
  hub.registry.register(new TimelineModule());
  hub.registry.register(new PreviewModule());
  hub.registry.register(new HistoryModule());
  hub.registry.register(new UpdaterModule());
  hub.registry.register(new DebugModule());

  await hub.start(moduleConfig);
  attachHubDiagnostics(hub);

  window.addEventListener("beforeunload", (e) => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri && hub.doc.getTabs().some((t) => t.dirty)) {
      e.preventDefault();
      e.returnValue = "";
      return;
    }
    detachHubDiagnostics();
    hub.dispose();
  });
}

void bootstrap();
