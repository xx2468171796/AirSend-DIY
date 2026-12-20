import "./routing.css";
import { mountDiyRoutingUi } from "./routing_panel";

queueMicrotask(() => {
  void mountDiyRoutingUi();
});
