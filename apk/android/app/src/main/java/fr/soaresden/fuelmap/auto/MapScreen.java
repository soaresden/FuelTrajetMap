package fr.soaresden.fuelmap.auto;

import fr.soaresden.fuelmap.diag.Diag;
import android.content.Intent;
import android.net.Uri;

import androidx.annotation.NonNull;
import androidx.car.app.CarContext;
import androidx.car.app.CarToast;
import androidx.car.app.Screen;
import androidx.car.app.model.Action;
import androidx.car.app.model.ActionStrip;
import androidx.car.app.model.Template;
import androidx.car.app.model.ItemList;
import androidx.car.app.model.ListTemplate;
import androidx.car.app.model.Row;
import androidx.car.app.navigation.model.MapController;
import androidx.car.app.navigation.model.MapWithContentTemplate;
import androidx.car.app.model.CarIcon;

/**
 * Catégorie POI (FuelMap = répertoire de stations, pas une appli de navigation) : MapWithContentTemplate = notre carte (même surface)
 * + le panneau obligatoire de l'hôte, à gauche. Ce panneau sert de raccourcis (Naviguer, Mon trajet, Stations, Pénurie) ; ses lignes
 * sont FIXES : l'hôte compte chaque changement de titre / nombre de lignes (5 au plus, puis il ferme l'appli). Seuls les sous-titres
 * changent (la page les envoie : AndroidAuto.panel). Le guidage, c'est l'appli GPS de la voiture (la dernière lancée : Google Maps,
 * Waze…) qui le fait : AndroidAuto.navPlan → ACTION_NAVIGATE sans appli précise. Depuis la 1.8.9, plus aucun guidage FuelMap.
 */
public class MapScreen extends Screen {
    final CarWebSurface surface;
    private double targetLat, targetLon; private String targetLabel;
    double navLat, navLon; long navAt; // dernière demande « Y aller » (pour reconnaître un renvoi de l'hôte vers nous-mêmes)
    private String pGo = "Choisis une station, ou prépare un trajet", pTrip = "Destination › réservoir › arrêts", pNear = "Stations de la carte, de la moins chère à la plus chère";
    private boolean panelPending;
    private final CarIcon myLocation;

    public MapScreen(@NonNull CarContext ctx) {
        super(ctx);
        myLocation = new CarIcon.Builder(androidx.core.graphics.drawable.IconCompat.createWithResource(ctx, fr.soaresden.fuelmap.R.drawable.ic_my_location)).build();
        surface = new CarWebSurface(ctx, new CarWebSurface.TargetListener() {
            // plus de guidage FuelMap (1.8.9) : ni fiche de manœuvre, ni voix
            @Override public void onRouting(String json) { }
            @Override public void onStopRouting() { }
            @Override public void onSpeak(String text) { }
            @Override public void onSpeakAs(String text, String cat, float vol) { }
            @Override public void onTarget(double lat, double lon, String label) { targetLat = lat; targetLon = lon; targetLabel = label; Diag.i("FuelMapCar", "cible = " + label); }
            @Override public void onNavigate(double lat, double lon, String label) { openMaps(lat, lon, label != null ? label : "Station"); }
            @Override public void onSearch() { openSearch(); }
            @Override public void onOpenMaps(double lat, double lon, String label) { openMaps(lat, lon, label); }
            @Override public void onAskAgenda() { askAgenda(); }
            @Override public void onNote() { openNote(); }
            @Override public void onPanel(String json) { setPanel(json); }
            @Override public void onNavPlan(String json) { sendPlan(json, null); }
            @Override public void onBuyPlus() { PlusNotify.show(getCarContext()); CarToast.makeText(getCarContext(), "Regarde ton téléphone : touche la notification FuelMap Plus", CarToast.LENGTH_LONG).show(); }
        });
    }

    @NonNull
    @Override
    public Template onGetTemplate() {
        // Lignes et titres TOUJOURS identiques (sinon l'hôte compte un nouvel écran) ; seuls les sous-titres bougent.
        ItemList.Builder rows = new ItemList.Builder()
            .addItem(row("🧭 Naviguer avec la dernière appli GPS lancée", pGo, () -> page("hostGo()"))) // la page envoie à l'appli GPS de la voiture
            .addItem(row("🗺️ Mon trajet", pTrip, () -> page("tripView()")))
            .addItem(row("⛽ Stations autour", pNear, () -> page("openMode('map','list')")))
            .addItem(row("🚨 Pénurie", "Les stations les plus sûres autour de moi", () -> page("openMode('shortage')")));
        ListTemplate list = new ListTemplate.Builder().setTitle("FuelMap").setSingleList(rows.build()).build();
        return new MapWithContentTemplate.Builder()
            .setContentTemplate(list)
            .setMapController(new MapController.Builder()
                .setMapActionStrip(new ActionStrip.Builder().addAction(Action.PAN).build()) // pour recevoir les gestes sur la carte
                .setPanModeListener(inPan -> { })
                .build())
            .setActionStrip(new ActionStrip.Builder()
                .addAction(new Action.Builder().setIcon(myLocation).setOnClickListener(() -> surface.run("window.__fuelmapCar&&window.__fuelmapCar.recenter?window.__fuelmapCar.recenter():window.__fuelmapAPI&&(window.__fuelmapAPI.setFollow(true),window.__fuelmapAPI.locate().catch(function(){}))")).build())
                .build())
            .build();
    }
    private Row row(String title, String text, Runnable click) {
        return new Row.Builder().setTitle(title).addText(text).setOnClickListener(click::run).build();
    }
    private void page(String call) { surface.run("window.__fuelmapCar&&window.__fuelmapCar." + call); }
    /** La page renvoie une chaîne JSON… dans du JSON (résultat d'evaluateJavascript). */
    private static String unquote(String v) {
        try { Object o = v == null ? null : new org.json.JSONTokener(v).nextValue(); return o instanceof String ? (String) o : null; } catch (Exception e) { return null; }
    }

    /** Sous-titres du panneau envoyés par la page : on ne redessine que s'ils ont changé. */
    void setPanel(String json) {
        try {
            org.json.JSONObject o = new org.json.JSONObject(json);
            String g = o.optString("go", pGo), t = o.optString("trip", pTrip), n = o.optString("near", pNear);
            if (g.equals(pGo) && t.equals(pTrip) && n.equals(pNear)) return;
            pGo = g; pTrip = t; pNear = n;
            if (panelPending) return; // au plus un redessin toutes les 1,5 s (la carte bouge → le nombre de stations change)
            panelPending = true;
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> { panelPending = false; invalidate(); }, 1500);
        } catch (Exception e) { Diag.w("FuelMapCar", "panneau refusé : " + e); }
    }

    /**
     * « Naviguer » : ce que la page a préparé part vers l'appli GPS de la voiture (la dernière lancée : Google Maps, Waze…).
     * A = un arrêt carburant ; D = la destination ; E = « Trajet complet » : lien Google Maps « itinéraire » avec toutes les étapes
     * (validé en 1.8.4 avec Maps ; Waze n'accepte aucune étape par lien).
     */
    private void sendPlan(String json, String variant) {
        try {
            org.json.JSONObject plan = json == null ? null : new org.json.JSONObject(json);
            org.json.JSONArray st = plan != null ? plan.optJSONArray("stops") : null;
            org.json.JSONObject stop = st != null && st.length() > 0 ? st.optJSONObject(0) : null;
            org.json.JSONObject dest = plan != null ? plan.optJSONObject("dest") : null;
            Diag.i("FuelMapCar", "Naviguer : plan = " + plan);
            java.util.List<String> uris = new java.util.ArrayList<>();
            if (variant == null && plan != null && plan.has("variant")) variant = plan.optString("variant");
            String v = variant != null ? variant : stop != null ? "A" : "D";
            switch (v) {
                case "A": if (stop != null) uris.add(geo(stop, "navigation")); break;
                case "E": if (stop != null && dest != null) uris.add(dirUrl(st, dest)); else if (stop != null) uris.add(geo(stop, "navigation")); break;
                default: if (dest != null) uris.add(geo(dest, "navigation"));
            }
            if (uris.isEmpty()) {
                CarToast.makeText(getCarContext(), "Choisis d'abord une station, ou prépare un trajet (Mon trajet)", CarToast.LENGTH_LONG).show();
                return;
            }
            if (variant == null && stop != null && dest != null) CarToast.makeText(getCarContext(), "Direction " + stop.optString("label") + ". Après le plein, « Naviguer » pour la suite.", CarToast.LENGTH_LONG).show();
            sendNav(uris, 0);
        } catch (Exception e) { Diag.w("FuelMapCar", "Naviguer : " + e); }
    }

    private static String ll(org.json.JSONObject p) { return p.optDouble("lat") + "," + p.optDouble("lon"); }
    /** Tous les arrêts, séparés par sep (« | » pour Maps). */
    private static String lls(org.json.JSONArray st, String sep) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < st.length(); i++) { if (i > 0) b.append(sep); b.append(ll(st.optJSONObject(i))); }
        return b.toString();
    }
    private static String dirUrl(org.json.JSONArray stops, org.json.JSONObject dest) {
        return "https://www.google.com/maps/dir/?api=1&destination=" + ll(dest) + "&waypoints=" + Uri.encode(lls(stops, "|"), ",") + "&travelmode=driving&dir_action=navigate";
    }
    private static String geo(org.json.JSONObject p, String intent) {
        double lat = p.optDouble("lat"), lon = p.optDouble("lon");
        return "geo:" + lat + "," + lon + "?q=" + lat + "," + lon + "(" + Uri.encode(p.optString("label", "Arrêt")) + ")&intent=" + intent;
    }
    /** Envoi à l'appli de navigation de la voiture : l'hôte choisit la dernière lancée (Google Maps, Waze…). */
    private void sendNav(java.util.List<String> uris, int i) {
        if (i >= uris.size()) return;
        try {
            getCarContext().startCarApp(new Intent(CarContext.ACTION_NAVIGATE, Uri.parse(uris.get(i))));
            navAt = android.os.SystemClock.uptimeMillis(); Diag.i("FuelMapCar", "envoyé à l'appli GPS " + (i + 1) + "/" + uris.size() + " : " + uris.get(i));
        } catch (Exception e) {
            Diag.w("FuelMapCar", "refusé par l'hôte " + (i + 1) + "/" + uris.size() + " : " + e + " ← " + uris.get(i));
            try { CarToast.makeText(getCarContext(), "Refusé : " + e.getClass().getSimpleName(), CarToast.LENGTH_LONG).show(); } catch (Exception ignored) { }
        }
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> sendNav(uris, i + 1), 3000);
    }

    /** Agenda : autorisation demandée sur le téléphone (invite de l'hôte), puis la page relit les rendez-vous. */
    private void askAgenda() {
        try {
            getCarContext().requestPermissions(java.util.Collections.singletonList(android.Manifest.permission.READ_CALENDAR), (granted, rejected) -> {
                Diag.i("FuelMapCar", "agenda : accordé " + granted + ", refusé " + rejected);
                surface.run("window.__fuelmapCar&&window.__fuelmapCar.render()");
            });
        } catch (Exception e) { Diag.w("FuelMapCar", "demande d'accès à l'agenda impossible : " + e); }
    }

    /** Bloc-notes : écran de saisie de l'hôte, la note revient à la page qui l'enregistre (heure, endroit). */
    private void openNote() {
        getScreenManager().push(new NoteScreen(getCarContext(), text ->
            surface.run("window.__fuelmapCar&&window.__fuelmapCar.addNote(" + org.json.JSONObject.quote(text) + ")")));
    }

    /** Destination du trajet : écran de recherche de l'hôte, puis la page calcule le trajet depuis la voiture. */
    private void openSearch() {
        getScreenManager().push(new SearchScreen(getCarContext(), (lat, lon, label) ->
            surface.run("window.__fuelmapCar&&window.__fuelmapCar.setDest({lat:" + lat + ",lon:" + lon + ",label:" + org.json.JSONObject.quote(label) + "})")));
    }

    /** Guidage par Google Maps / Waze sur le téléphone (bouton 📱 de la carte de station) : on lance, puis on s'efface. */
    void openMaps(double lat, double lon, String label) {
        navLat = lat; navLon = lon; navAt = android.os.SystemClock.uptimeMillis();
        if (phoneNavigation(lat, lon, label)) {
            CarToast.makeText(getCarContext(), "Guidage lancé dans l'appli de navigation du téléphone", CarToast.LENGTH_LONG).show();
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> { try { Diag.i("FuelMapCar", "on s'efface devant l'appli de navigation"); getCarContext().finishCarApp(); } catch (Exception e) { Diag.w("FuelMapCar", "finishCarApp : " + e); } }, 800);
        } else CarToast.makeText(getCarContext(), "Impossible de lancer Google Maps / Waze", CarToast.LENGTH_LONG).show();
    }

    /** Démarre le guidage Google Maps (ou Waze) côté téléphone : connecté à Android Auto, il prend l'écran de la voiture. */
    private boolean phoneNavigation(double lat, double lon, String label) {
        Intent[] tries = {
            new Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=" + lat + "," + lon)).setPackage("com.google.android.apps.maps"),
            new Intent(Intent.ACTION_VIEW, Uri.parse("waze://?ll=" + lat + "," + lon + "&navigate=yes")).setPackage("com.waze"),
            new Intent(Intent.ACTION_VIEW, Uri.parse("geo:" + lat + "," + lon + "?q=" + lat + "," + lon + "(" + Uri.encode(label == null ? "Station" : label) + ")"))
        };
        // Sur l'écran du téléphone (pas celui de la voiture : interdit), depuis le contexte de l'application.
        android.content.Context app = getCarContext().getApplicationContext();
        android.os.Bundle opts = android.app.ActivityOptions.makeBasic().setLaunchDisplayId(android.view.Display.DEFAULT_DISPLAY).toBundle();
        for (Intent i : tries) {
            try {
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                if (i.resolveActivity(app.getPackageManager()) == null) { Diag.i("FuelMapCar", "pas d'appli pour " + i.getData()); continue; }
                app.startActivity(i, opts); Diag.i("FuelMapCar", "navigation téléphone : " + i.getData()); return true;
            } catch (Exception e) { Diag.w("FuelMapCar", "navigation téléphone refusée : " + e); }
        }
        return false;
    }
}
