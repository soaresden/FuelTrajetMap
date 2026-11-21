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
import androidx.car.app.model.CarColor;
import androidx.car.app.model.Template;
import androidx.car.app.model.ItemList;
import androidx.car.app.model.ListTemplate;
import androidx.car.app.model.Row;
import androidx.car.app.navigation.model.MapController;
import androidx.car.app.navigation.model.MapWithContentTemplate;
import androidx.car.app.model.CarIcon;
import androidx.car.app.model.DateTimeWithZone;
import androidx.car.app.model.Distance;
import androidx.car.app.navigation.NavigationManager;
import androidx.car.app.navigation.model.Destination;
import androidx.car.app.navigation.model.Maneuver;
import androidx.car.app.navigation.model.NavigationTemplate;
import androidx.car.app.navigation.model.RoutingInfo;
import androidx.car.app.navigation.model.Step;
import androidx.car.app.navigation.model.TravelEstimate;
import androidx.car.app.navigation.model.Trip;

/**
 * Catégorie POI (Google a refusé la catégorie Navigation) : MapWithContentTemplate = notre carte (même surface) + le panneau
 * obligatoire de l'hôte, à gauche. Ce panneau sert de raccourcis (Y aller, Trajet, Chercher, Stations, Pénurie) ; ses lignes sont
 * FIXES : l'hôte compte chaque changement de titre / nombre de lignes (5 au plus, puis il ferme l'appli). Seuls les sous-titres
 * changent (la page les envoie : AndroidAuto.panel). Le guidage, lui, part vers Google Maps / Waze (AndroidAuto.navPlan).
 *
 * Ancien texte : la carte FuelMap (appli web, mode voiture) sur TOUT l'écran de la voiture, sans carte d'infos
 * de l'hôte. Le NavigationTemplate est le seul modèle plein écran : il n'ajoute que des boutons flottants,
 * d'où la catégorie « navigation » du service. Boutons : « Y aller » vers la station visée par la page
 * (prochain arrêt du trajet, sinon meilleur plein) et la liste des stations proches.
 */
public class MapScreen extends Screen {
    final CarWebSurface surface;
    private double targetLat, targetLon; private String targetLabel;
    double navLat, navLon; long navAt; // dernière demande « Y aller » (pour reconnaître un renvoi de l'hôte vers nous-mêmes)
    private String pGo = "Choisis une station, ou prépare un trajet", pTrip = "Destination › réservoir › arrêts", pNear = "Stations de la carte, de la moins chère à la plus chère";
    private boolean panelPending;
    private RoutingInfo routing; private TravelEstimate estimate; private boolean navigating; private final CarVoice voice; private final CarIcon myLocation;

    public MapScreen(@NonNull CarContext ctx) {
        super(ctx);
        voice = new CarVoice(ctx);
        myLocation = new CarIcon.Builder(androidx.core.graphics.drawable.IconCompat.createWithResource(ctx, fr.soaresden.fuelmap.R.drawable.ic_my_location)).build();
        surface = new CarWebSurface(ctx, new CarWebSurface.TargetListener() {
            @Override public void onRouting(String json) { setRouting(json); }
            @Override public void onStopRouting() { stopRouting(); }
            @Override public void onSpeak(String text) { voice.speak(text); }
            @Override public void onSpeakAs(String text, String cat, float vol) { voice.speak(text, cat, vol); }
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
            .addItem(row("🧭 Y aller avec Maps / Waze", pGo, () -> page("hostGo()"))) // la page envoie (appli choisie) ET suit le trajet sans voix
            .addItem(row("🗺️ Mon trajet", pTrip, () -> page("tripView()")))
            .addItem(row("⛽ Stations autour", pNear, () -> page("openMode('map','list')")))
            .addItem(row("🚨 Pénurie", "Les stations les plus sûres autour de moi", () -> page("openMode('shortage')")))
            .addItem(row("🧪 Essai : trajet complet dans Maps", "Variantes A · E · F · G", () -> getScreenManager().push(new EssaiScreen())));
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
     * « Y aller » : le trajet préparé par la page part vers l'appli de navigation de la voiture (Maps / Waze).
     * Sans variante : la façon validée (A) = le prochain arrêt carburant ; sans arrêt, la destination. Après le plein, un nouveau
     * « Y aller » envoie la suite (la page retire les arrêts dépassés).
     */
    private void sendPlan(String json, String variant) {
        try {
            org.json.JSONObject plan = json == null ? null : new org.json.JSONObject(json);
            org.json.JSONArray st = plan != null ? plan.optJSONArray("stops") : null;
            org.json.JSONObject stop = st != null && st.length() > 0 ? st.optJSONObject(0) : null;
            org.json.JSONObject dest = plan != null ? plan.optJSONObject("dest") : null;
            Diag.i("FuelMapCar", "Y aller " + (variant == null ? "" : "(essai " + variant + ") ") + ": plan = " + plan);
            java.util.List<String> uris = new java.util.ArrayList<>();
            if (variant == null && plan != null && plan.has("variant")) variant = plan.optString("variant"); // « Trajet complet » de la page
            // appli choisie dans la page (deux boutons Google Maps / Waze) : posée sur l'Intent ACTION_NAVIGATE
            String app = plan != null ? plan.optString("app", "") : "";
            navPkg = "waze".equals(app) ? "com.waze" : "maps".equals(app) ? "com.google.android.apps.maps" : null;
            if ("waze".equals(app) && "E".equals(variant)) variant = "A"; // Waze n'accepte aucune étape par lien : le 1er arrêt seulement
            String v = variant != null ? variant : stop != null ? "A" : "D";
            switch (v) {
                case "A": if (stop != null) uris.add(geo(stop, "navigation")); break;
                case "B": if (stop != null && dest != null) { uris.add(geo(dest, "navigation")); uris.add(geo(stop, "add_a_stop")); } break;
                case "C": if (stop != null && dest != null) { uris.add(geo(stop, "navigation")); uris.add(geo(dest, "add_a_stop")); } break;
                // B (19/11) : Maps prend la destination, puis le 2e envoi REMPLACE le trajet (pas d'ajout d'étape) → tout en un seul envoi :
                case "E": if (stop != null && dest != null) uris.add(dirUrl(st, dest)); break;                     // lien Google Maps « itinéraire » avec étape, à l'hôte
                case "F": if (stop != null && dest != null) uris.add("google.navigation:q=" + ll(dest) + "&waypoints=" + lls(st, "|") + "&mode=d"); break; // ancien format Maps + étapes
                case "G": if (stop != null && dest != null) { phoneDir(st, dest); return; } break;                 // même lien que E, ouvert sur le TÉLÉPHONE
                default: if (dest != null) uris.add(geo(dest, "navigation"));
            }
            if (uris.isEmpty()) {
                CarToast.makeText(getCarContext(), variant == null ? "Choisis d'abord une station, ou prépare un trajet (Mon trajet)" : "Il faut un trajet avec un arrêt carburant ET une destination", CarToast.LENGTH_LONG).show();
                return;
            }
            if (variant == null && stop != null && dest != null) CarToast.makeText(getCarContext(), "Direction " + stop.optString("label") + ". Après le plein, « Y aller » pour la suite.", CarToast.LENGTH_LONG).show();
            sendNav(uris, 0);
        } catch (Exception e) { Diag.w("FuelMapCar", "Y aller : " + e); }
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
    /** Essai G : l'itinéraire avec étape ouvert dans Maps sur le téléphone ; dans la voiture, Maps devrait reprendre ce guidage. */
    private void phoneDir(org.json.JSONArray stops, org.json.JSONObject dest) {
        String u = dirUrl(stops, dest);
        try {
            android.content.Context app = getCarContext().getApplicationContext();
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(u)).setPackage("com.google.android.apps.maps").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            android.os.Bundle opts = android.app.ActivityOptions.makeBasic().setLaunchDisplayId(android.view.Display.DEFAULT_DISPLAY).toBundle();
            app.startActivity(i, opts);
            Diag.i("FuelMapCar", "essai G : lien ouvert sur le téléphone " + u);
            CarToast.makeText(getCarContext(), "Ouvert dans Maps sur le téléphone : touche l'icône Maps de la voiture", CarToast.LENGTH_LONG).show();
        } catch (Exception e) {
            Diag.w("FuelMapCar", "essai G refusé : " + e + " ← " + u);
            CarToast.makeText(getCarContext(), "G refusé : " + e.getClass().getSimpleName(), CarToast.LENGTH_LONG).show();
        }
    }

    /** Écran d'essai (temporaire) : les façons d'envoyer arrêt + destination, pour voir ce que Maps / Waze acceptent. */
    private class EssaiScreen extends Screen {
        EssaiScreen() { super(MapScreen.this.getCarContext()); }
        private Row r(String title, String text, String v) {
            return new Row.Builder().setTitle(title).addText(text).setOnClickListener(() ->
                surface.eval("JSON.stringify(window.__fuelmapCar&&window.__fuelmapCar.navPlan?window.__fuelmapCar.navPlan():null)", x -> sendPlan(unquote(x), v))).build();
        }
        @NonNull @Override public Template onGetTemplate() {
            return new ListTemplate.Builder().setTitle("Essai Maps / Waze").setHeaderAction(Action.BACK).setSingleList(new ItemList.Builder()
                .addItem(r("A · Station seule", "ce que fait « Y aller » aujourd'hui", "A"))
                .addItem(r("E · Lien Maps avec étape", "station + destination en un seul envoi", "E"))
                .addItem(r("F · google.navigation avec étape", "station + destination en un seul envoi", "F"))
                .addItem(r("G · Lien Maps ouvert sur le téléphone", "puis toucher Maps dans la voiture", "G")).build()).build();
        }
    }
    private static String geo(org.json.JSONObject p, String intent) {
        double lat = p.optDouble("lat"), lon = p.optDouble("lon");
        return "geo:" + lat + "," + lon + "?q=" + lat + "," + lon + "(" + Uri.encode(p.optString("label", "Arrêt")) + ")&intent=" + intent;
    }
    /** Un geo: après l'autre, 3 s d'écart (la 2e demande part alors que l'appli de navigation a déjà pris l'écran). */
    private String navPkg; // com.waze / com.google.android.apps.maps, ou null = l'appli de navigation par défaut de la voiture
    private void sendNav(java.util.List<String> uris, int i) {
        if (i >= uris.size()) return;
        String pkg = navPkg;
        try {
            Intent it = new Intent(CarContext.ACTION_NAVIGATE, Uri.parse(uris.get(i)));
            if (pkg != null) it.setPackage(pkg);
            getCarContext().startCarApp(it);
            navAt = android.os.SystemClock.uptimeMillis(); Diag.i("FuelMapCar", "envoyé à " + (pkg != null ? pkg : "l'appli de navigation") + " " + (i + 1) + "/" + uris.size() + " : " + uris.get(i));
        } catch (Exception e) {
            Diag.w("FuelMapCar", "refusé par l'hôte (" + pkg + ") " + (i + 1) + "/" + uris.size() + " : " + e + " ← " + uris.get(i));
            if (pkg != null) { // l'hôte refuse de viser une appli précise : on envoie sans, il prend l'appli de navigation par défaut
                try {
                    getCarContext().startCarApp(new Intent(CarContext.ACTION_NAVIGATE, Uri.parse(uris.get(i))));
                    navAt = android.os.SystemClock.uptimeMillis(); Diag.i("FuelMapCar", "renvoyé sans appli précise : " + uris.get(i));
                    CarToast.makeText(getCarContext(), "La voiture a ouvert l'appli de navigation par défaut", CarToast.LENGTH_LONG).show();
                } catch (Exception e2) {
                    Diag.w("FuelMapCar", "refusé aussi sans appli précise : " + e2);
                    try { CarToast.makeText(getCarContext(), "Refusé : " + e2.getClass().getSimpleName(), CarToast.LENGTH_LONG).show(); } catch (Exception ignored) { }
                }
            } else try { CarToast.makeText(getCarContext(), "Refusé : " + e.getClass().getSimpleName(), CarToast.LENGTH_LONG).show(); } catch (Exception ignored) { }
        }
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> sendNav(uris, i + 1), 3000);
    }

    /** Ancien écran (catégorie NAVIGATION), gardé pour revenir en arrière si l'essai échoue. */
    @SuppressWarnings("unused")
    private Template navigationTemplate() {
        NavigationTemplate.Builder b = new NavigationTemplate.Builder();
        // Seulement la fiche de manœuvre (en haut à gauche). Pas de setDestinationTravelEstimate : sa carte « temps restant » en bas à
        // gauche faisait réserver par l'hôte toute la colonne de gauche, et la page se retrouvait poussée vers le milieu. L'arrivée est
        // écrite par la page (bandeau du bas) ; le tableau de bord de la voiture la reçoit toujours par updateTrip.
        if (routing != null) b.setNavigationInfo(routing);
        return b
            .setActionStrip(new ActionStrip.Builder()
                .addAction(routing != null
                    ? new Action.Builder().setTitle("⏹ Arrêter").setFlags(Action.FLAG_PRIMARY).setBackgroundColor(CarColor.RED).setOnClickListener(() -> surface.run("window.__fuelmapCar&&window.__fuelmapCar.stopGuide()")).build()
                    : new Action.Builder().setTitle("🧭 Y aller").setFlags(Action.FLAG_PRIMARY).setBackgroundColor(CarColor.GREEN).setOnClickListener(this::navigate).build())
                // « ma position » : cercle avec un point, comme Google Maps
                .addAction(new Action.Builder().setIcon(myLocation).setOnClickListener(() -> surface.run("window.__fuelmapCar&&window.__fuelmapCar.recenter?window.__fuelmapCar.recenter():window.__fuelmapAPI&&(window.__fuelmapAPI.setFollow(true),window.__fuelmapAPI.locate().catch(function(){}))")).build())
                // 🔍 (Trajet › Destination) et 📝 (colonne de la page) ne sont plus ici : la barre de l'hôte prend moins de place
                .build())
            .setMapActionStrip(new ActionStrip.Builder().addAction(Action.PAN).build()) // obligatoire pour recevoir les gestes sur la carte…
            .setPanModeListener(inPan -> { })                                            // …et l'hôte n'active le déplacement que si un écouteur existe
            .build();
    }

    /** Fiche de manœuvre + arrivée, dessinées par l'hôte à partir de ce que la page calcule (voir car.js updateGuide). */
    void setRouting(String json) {
        try {
            org.json.JSONObject o = new org.json.JSONObject(json);
            String kind = o.optString("kind", "straight"), cue = o.optString("cue", "Continuez"), road = o.optString("road", "");
            int distM = o.optInt("distM", 0); double remainKm = o.optDouble("remainKm", 0); double remainMin = o.optDouble("remainMin", 0); long eta = o.optLong("etaMs", System.currentTimeMillis());
            Maneuver.Builder mb = new Maneuver.Builder(maneuverType(kind));
            if (kind.equals("roundabout")) mb.setRoundaboutExitNumber(Math.max(1, o.optInt("exit", 1)));
            Step.Builder sb = new Step.Builder(cue).setManeuver(mb.build()); if (!road.isEmpty()) sb.setRoad(road);
            Step step = sb.build();
            Distance toNext = distM >= 1000 ? Distance.create(distM / 1000.0, Distance.UNIT_KILOMETERS) : Distance.create(Math.max(0, distM), Distance.UNIT_METERS);
            Distance remain = remainKm >= 1 ? Distance.create(remainKm, Distance.UNIT_KILOMETERS) : Distance.create(Math.max(0, remainKm * 1000), Distance.UNIT_METERS);
            estimate = new TravelEstimate.Builder(remain, DateTimeWithZone.create(eta, java.util.TimeZone.getDefault())).setRemainingTimeSeconds((long) Math.max(0, remainMin * 60)).build();
            routing = new RoutingInfo.Builder().setCurrentStep(step, toNext).build();
            if (!navigating) { navigating = true; Diag.i("FuelMapCar", "guidage de la page (non remonté à l'hôte : catégorie POI)"); }
        } catch (Exception e) { Diag.w("FuelMapCar", "fiche de guidage refusée : " + e + " ← " + json); }
    }
    void stopRouting() {
        routing = null; estimate = null;
        navigating = false;
    }
    private static int maneuverType(String k) {
        switch (k) {
            case "depart": return Maneuver.TYPE_DEPART;
            case "left": return Maneuver.TYPE_TURN_NORMAL_LEFT; case "right": return Maneuver.TYPE_TURN_NORMAL_RIGHT;
            case "slight-left": return Maneuver.TYPE_TURN_SLIGHT_LEFT; case "slight-right": return Maneuver.TYPE_TURN_SLIGHT_RIGHT;
            case "sharp-left": return Maneuver.TYPE_TURN_SHARP_LEFT; case "sharp-right": return Maneuver.TYPE_TURN_SHARP_RIGHT;
            case "uturn-left": return Maneuver.TYPE_U_TURN_LEFT; case "uturn-right": return Maneuver.TYPE_U_TURN_RIGHT;
            case "roundabout": return Maneuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CCW; case "exit-roundabout": return Maneuver.TYPE_ROUNDABOUT_EXIT_CCW;
            case "merge-left": return Maneuver.TYPE_MERGE_LEFT; case "merge-right": return Maneuver.TYPE_MERGE_RIGHT; case "merge": return Maneuver.TYPE_MERGE_SIDE_UNSPECIFIED;
            case "on-ramp-left": return Maneuver.TYPE_ON_RAMP_NORMAL_LEFT; case "on-ramp-right": return Maneuver.TYPE_ON_RAMP_NORMAL_RIGHT;
            case "off-ramp-left": return Maneuver.TYPE_OFF_RAMP_NORMAL_LEFT; case "off-ramp-right": return Maneuver.TYPE_OFF_RAMP_NORMAL_RIGHT;
            case "fork-left": return Maneuver.TYPE_FORK_LEFT; case "fork-right": return Maneuver.TYPE_FORK_RIGHT;
            case "arrive-left": return Maneuver.TYPE_DESTINATION_LEFT; case "arrive-right": return Maneuver.TYPE_DESTINATION_RIGHT; case "arrive": return Maneuver.TYPE_DESTINATION;
            default: return Maneuver.TYPE_STRAIGHT;
        }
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

    /** « Y aller » : guidage FuelMap dans la page (itinéraire dessiné, distance/temps, la carte suit la voiture). */
    private void navigate() {
        Diag.i("FuelMapCar", "Y aller → guidage FuelMap");
        surface.run("window.__fuelmapCar&&window.__fuelmapCar.go&&window.__fuelmapCar.go()");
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
