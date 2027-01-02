package com.alhafez.shop;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * النشاط الرئيسي لتطبيق محل كهربائيات - وكيل الحافظ (v2.0.0 - Multi-Branch Cloud + Offline)
 * يفتح التطبيق عبر Chrome Custom Tab بترويسة زرقاء ملكية ليعمل تسجيل دخول Google والمزامنة
 * السحابية بين الفرعين ووضع الأوفلاين ومشاركة واتساب بسلاسة تامة (بدون قيود WebView OAuth)،
 * مع بديل احتياطي مدمج يعمل عبر WebView محلي في حال عدم توفر متصفح Chrome.
 */
public class MainActivity extends Activity {

    private static final String LIVE_PWA_URL = "https://ghaithmok9-star.github.io/alhafez-shop-pwa/";
    private static final String VIRTUAL_HOST = "alhafez.local";
    private static final String START_URL = "https://" + VIRTUAL_HOST + "/index.html";
    private static final int REQ_FILE_CHOOSER = 1001;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private long lastBackPressed = 0L;
    private boolean launchedCustomTab = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(Color.parseColor("#0D47A1"));
        }

        // استخدام Chrome Custom Tab عند توفر Chrome لدعم تسجيل دخول Google والمزامنة السحابية بين الفرعين
        if (tryLaunchChromeCustomTab()) {
            launchedCustomTab = true;
            return;
        }

        // بديل احتياطي كامل أوفلاين عبر WebView محلي في حال عدم وجود Chrome
        setupOfflineWebView();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (launchedCustomTab) {
            // بعد العودة من Custom Tab نغلق الشاشة الوسيطة بسلاسة
            finish();
        }
    }

    private boolean tryLaunchChromeCustomTab() {
        String chromePkg = findInstalledChromePackage();
        if (chromePkg == null) return false;

        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(LIVE_PWA_URL));
            intent.setPackage(chromePkg);

            // تفعيل وضع Custom Tabs بدون مكتبات AndroidX خارجية
            Bundle extras = new Bundle();
            extras.putBinder("android.support.customtabs.extra.SESSION", null);
            intent.putExtras(extras);
            intent.putExtra("android.support.customtabs.extra.TOOLBAR_COLOR", Color.parseColor("#0D47A1"));
            intent.putExtra("android.support.customtabs.extra.ENABLE_URLBAR_HIDING", true);
            intent.putExtra("android.support.customtabs.extra.TITLE_VISIBILITY", 1);
            intent.putExtra("android.support.customtabs.extra.SHARE_MENU_ITEM", false);

            startActivity(intent);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private String findInstalledChromePackage() {
        PackageManager pm = getPackageManager();
        String[] candidates = new String[]{
                "com.android.chrome",
                "com.chrome.beta",
                "com.chrome.dev",
                "com.sec.android.app.sbrowser"
        };
        for (String pkg : candidates) {
            try {
                pm.getPackageInfo(pkg, 0);
                return pkg;
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    private void setupOfflineWebView() {
        webView = new WebView(this);
        webView.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setTextZoom(100);

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && VIRTUAL_HOST.equalsIgnoreCase(uri.getHost())) {
                    return serveLocalAsset(uri.getPath());
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
                if ("tel".equals(scheme) || "mailto".equals(scheme) || "whatsapp".equals(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                if (("http".equals(scheme) || "https".equals(scheme)) && !VIRTUAL_HOST.equalsIgnoreCase(uri.getHost())) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                return false;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("وكيل الحافظ")
                        .setMessage(message)
                        .setPositiveButton("حسناً", (dialog, which) -> result.confirm())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("تأكيد")
                        .setMessage(message)
                        .setPositiveButton("نعم", (dialog, which) -> result.confirm())
                        .setNegativeButton("إلغاء", (dialog, which) -> result.cancel())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams
            ) {
                if (MainActivity.this.filePathCallback != null) {
                    MainActivity.this.filePathCallback.onReceiveValue(null);
                }
                MainActivity.this.filePathCallback = filePathCallback;

                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(intent, "اختر ملف النسخة الاحتياطية (.json)"), REQ_FILE_CHOOSER);
                } catch (Exception e) {
                    MainActivity.this.filePathCallback = null;
                    Toast.makeText(MainActivity.this, "تعذر فتح منتقي الملفات", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }
        });

        webView.loadUrl(START_URL);
    }

    private WebResourceResponse serveLocalAsset(String rawPath) {
        String path = (rawPath == null || rawPath.isEmpty() || "/".equals(rawPath)) ? "index.html" : rawPath;
        if (path.startsWith("/")) {
            path = path.substring(1);
        }
        try {
            InputStream is = getAssets().open("www/" + path);
            String mime = guessMimeType(path);
            String encoding = mime.startsWith("image/") ? null : "UTF-8";
            WebResourceResponse resp = new WebResourceResponse(mime, encoding, is);
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "no-cache");
            resp.setResponseHeaders(headers);
            return resp;
        } catch (Exception e) {
            return new WebResourceResponse(
                    "text/plain",
                    "UTF-8",
                    404,
                    "Not Found",
                    null,
                    new ByteArrayInputStream("Not Found".getBytes())
            );
        }
    }

    private String guessMimeType(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                Uri uri = data.getData();
                if (uri != null) {
                    results = new Uri[]{uri};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "(function(){var m=document.querySelector('.modal:not(.hidden)');if(m){m.classList.add('hidden');document.body.style.overflow='';return 'closed';}return 'none';})()",
                value -> {
                    if ("\"closed\"".equals(value)) {
                        return;
                    }
                    long now = System.currentTimeMillis();
                    if (now - lastBackPressed < 2000L) {
                        finish();
                    } else {
                        lastBackPressed = now;
                        Toast.makeText(MainActivity.this, "اضغط رجوع مرة أخرى لإغلاق التطبيق", Toast.LENGTH_SHORT).show();
                    }
                }
        );
    }

    public class AndroidBridge {

        @JavascriptInterface
        public void shareText(String title, String text) {
            runOnUiThread(() -> {
                Intent sendIntent = new Intent(Intent.ACTION_SEND);
                sendIntent.setType("text/plain");
                sendIntent.putExtra(Intent.EXTRA_SUBJECT, title != null ? title : "وكيل الحافظ");
                sendIntent.putExtra(Intent.EXTRA_TEXT, text != null ? text : "");
                startActivity(Intent.createChooser(sendIntent, "مشاركة عبر واتساب / تلغرام"));
            });
        }

        @JavascriptInterface
        public void shareFile(String base64Data, String filename, String mimeType, String caption) {
            runOnUiThread(() -> {
                try {
                    String safeName = sanitizeFilename(filename);
                    File sharedDir = new File(getCacheDir(), "shared");
                    if (!sharedDir.exists()) sharedDir.mkdirs();

                    File outFile = new File(sharedDir, safeName);
                    byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(bytes);
                    }

                    Uri contentUri = Uri.parse("content://" + LocalFileProvider.AUTHORITY + "/" + safeName);
                    Intent shareIntent = new Intent(Intent.ACTION_SEND);
                    shareIntent.setType(mimeType != null ? mimeType : "*/*");
                    shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                    if (caption != null && !caption.isEmpty()) {
                        shareIntent.putExtra(Intent.EXTRA_TEXT, caption);
                        shareIntent.putExtra(Intent.EXTRA_SUBJECT, caption);
                    }
                    shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(shareIntent, "مشاركة الملف عبر واتساب / تلغرام"));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "تعذرت مشاركة الملف: " + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface
        public boolean saveFileToDownloads(String base64Data, String filename, String mimeType) {
            try {
                String safeName = sanitizeFilename(filename);
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, mimeType != null ? mimeType : "application/octet-stream");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);

                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri != null) {
                        try (OutputStream os = resolver.openOutputStream(uri)) {
                            if (os != null) {
                                os.write(bytes);
                                return true;
                            }
                        }
                    }
                } else {
                    File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir != null) {
                        if (!dir.exists()) dir.mkdirs();
                        File file = new File(dir, safeName);
                        try (FileOutputStream fos = new FileOutputStream(file)) {
                            fos.write(bytes);
                            return true;
                        }
                    }
                }
            } catch (Exception ignored) {
            }
            return false;
        }

        private String sanitizeFilename(String name) {
            if (name == null || name.trim().isEmpty()) return "file.dat";
            return name.replaceAll("[^a-zA-Z0-9._-]", "_");
        }
    }
}
