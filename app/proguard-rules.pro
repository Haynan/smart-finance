# Kotlinx Serialization
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.financasdocasal.app.domain.model.**$$serializer { *; }
-keepclassmembers class com.financasdocasal.app.domain.model.** {
    *** Companion;
}
-keepclasseswithmembers class com.financasdocasal.app.domain.model.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.financasdocasal.app.data.repository.PersistedSession** { *; }
-keepclassmembers class com.financasdocasal.app.data.repository.PersistedSession {
    *** Companion;
}
-keepclasseswithmembers class com.financasdocasal.app.data.repository.PersistedSession {
    kotlinx.serialization.KSerializer serializer(...);
}

# Ktor / OkHttp / Supabase-kt
-dontwarn io.ktor.**
-dontwarn io.github.jan.supabase.**
-dontwarn org.slf4j.**
-dontwarn java.lang.invoke.**
-keep class io.ktor.** { *; }
-keep class io.github.jan.supabase.** { *; }
