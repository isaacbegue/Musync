# Project specific ProGuard rules
-keep class com.musync.desktop.** { *; }
-keep class app.tauri.** { *; }
-keep class androidx.webkit.** { *; }
-keepclasseswithmembernames class * {
    native <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-dontwarn **