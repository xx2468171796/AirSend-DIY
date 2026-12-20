import "./routing.css";
import { mountDiyRoutingUi } from "./routing_panel";
import { mountSoundbarControlUi } from "./soundbar_panel";

queueMicrotask(() => {
  void mountDiyRoutingUi();
  void mountSoundbarControlUi();
});
