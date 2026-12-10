# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# ---- FuelMap (R8 activé en 1.9.0 : exigence Play Store « DEX > 10 Mo », février 2027) ----
# Notre propre code reste tel quel : plugins Capacitor appelés depuis la page, ponts JavaScript (écran voiture),
# écrans Android Auto, alertes WorkManager. Il est petit ; R8 réduit surtout les bibliothèques (Guava, AndroidX).
-keep class fr.soaresden.fuelmap.** { *; }
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
-keepattributes *Annotation*,JavascriptInterface
# Achats Play (cordova-plugin-purchase, abonnement FuelMap Plus) : chargé par son nom depuis config.xml.
-keep class cc.fovea.** { *; }
-keep class org.apache.cordova.** { *; }
