// The map in the Android app: a page of its own, which tells the app where its pin is.
const map = L.map("map").setView([30, 0], 1);
L.tileLayer("/api/tiles/{z}/{x}/{y}", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(map);
map.attributionControl.setPrefix(false);
const circle = L.circle(map.getCenter(), { radius: 150, color: "#a84f05", weight: 2, fillOpacity: 0.12, interactive: false }).addTo(map);
function tell() {
  const { lat, lng } = map.getCenter().wrap();
  window.ReactNativeWebView?.postMessage(JSON.stringify({ lat, lon: lng, zoom: map.getZoom() }));
}
map.on("move", () => circle.setLatLng(map.getCenter()));
map.on("moveend", tell);
tell();
/** The app calls this. */
window.goTo = (lat, lon) => map.setView([lat, lon], 16);
