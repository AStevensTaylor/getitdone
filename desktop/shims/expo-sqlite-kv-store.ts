import { store } from "../host";

export default { getItemSync: store.get, setItemSync: store.set, removeItemSync: store.remove };
