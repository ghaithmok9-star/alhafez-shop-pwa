package com.alhafez.shop;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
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

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URLDecoder;
import java.util.HashMap;
import java.util.Map;

/**
 * تطبيق الأندرويد المستقل بالكامل (v3.0.1) — محل كهربائيات وكيل الحافظ
 * يعمل 100% داخل نافذة التطبيق المستقلة بملء الشاشة بدون متصفح خارجي،
 * ويدعم تسجيل الدخول الآمن بحساب Google عبر جسر Firebase الرسمي (apk-auth.html)
 * الذي يعيد المستخدم تلقائياً إلى داخل التطبيق المستقل مع توثيق Firebase Auth والمزامنة السحابية.
 */
public class MainActivity extends Activity {

    private static final String VIRTUAL_HOST = "alhafez.local";
    private static final String START_URL = "https://" + VIRTUAL_HOST + "/index.html";
    private static final String APK_AUTH_URL = "https://alhafez-shop-1086292745743.europe-west2.run.app/apk-auth.html";
    private static final int REQ_FILE_CHOOSER = 1001;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private long lastBackPressed = 0L;
    private boolean pageLoaded = false;
    private String pendingIdToken = null;
    private String pendingAccessToken = null;
    private String pendingAuthError = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(Color.parseColor("#0D47A1"));
        }

        // يعمل التطبيق دائماً 100% داخل نافذته المستقلة بملء الشاشة (بدون أي متصفح خارجي)
        setupStandaloneWebView();

        // معالجة حالة العودة من تسجيل دخول Google إن تم فتح التطبيق عبر رابط العودة
        handleAuthIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleAuthIntent(intent);
    }

    private void handleAuthIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();

        String idToken = intent.getStringExtra("id_token");
        String accessToken = intent.getStringExtra("access_token");
        String authError = intent.getStringExtra("auth_error");

        if (data != null && "alhafezshop".equalsIgnoreCase(data.getScheme())) {
            String fragment = data.getFragment();
            if (fragment != null && !fragment.isEmpty()) {
                for (String pair : fragment.split("&")) {
                    int eq = pair.indexOf('=');
                    if (eq > 0) {
                        String k = pair.substring(0, eq);
                        String v = pair.substring(eq + 1);
                        try {
                            v = URLDecoder.decode(v, "UTF-8");
                        } catch (Exception ignored) {
                        }
                        if ("id_token".equals(k)) idToken = v;
                        else if ("access_token".equals(k)) accessToken = v;
                        else if ("error".equals(k)) authError = v;
                    }
                }
            }
            if (idToken == null || idToken.isEmpty()) {
                String qToken = data.getQueryParameter("id_token");
                if (qToken != null && !qToken.isEmpty()) idToken = qToken;
            }
            if (accessToken == null || accessToken.isEmpty()) {
                String qAccess = data.getQueryParameter("access_token");
                if (qAccess != null && !qAccess.isEmpty()) accessToken = qAccess;
            }
            if (authError == null || authError.isEmpty()) {
                String qErr = data.getQueryParameter("error");
                if (qErr != null && !qErr.isEmpty()) authError = qErr;
            }
        }

        boolean hasId = idToken != null && !idToken.isEmpty();
        boolean hasAccess = accessToken != null && !accessToken.isEmpty();

        if (hasId || hasAccess) {
            pendingIdToken = hasId ? idToken : "";
            pendingAccessToken = hasAccess ? accessToken : "";
            pendingAuthError = null;
            deliverPendingAuthToWebView();
        } else if (authError != null && !authError.isEmpty()) {
            pendingAuthError = authError;
            deliverPendingAuthToWebView();
        }
    }

    private void deliverPendingAuthToWebView() {
        if (webView == null || !pageLoaded) return;

        if ((pendingIdToken != null && !pendingIdToken.isEmpty())
                || (pendingAccessToken != null && !pendingAccessToken.isEmpty())) {
            final String idTok = pendingIdToken != null ? pendingIdToken : "";
            final String accTok = pendingAccessToken != null ? pendingAccessToken : "";
            pendingIdToken = null;
            pendingAccessToken = null;
            final String jsId = JSONObject.quote(idTok);
            final String jsAcc = JSONObject.quote(accTok);
            runOnUiThread(() -> webView.evaluateJavascript(
                    "(function(){ window.__pendingNativeTokens = {idToken: " + jsId + ", accessToken: " + jsAcc + "}; if (typeof window.__completeNativeGoogleSignIn === 'function') { window.__completeNativeGoogleSignIn(" + jsId + ", " + jsAcc + "); } })()",
                    null
            ));
        } else if (pendingAuthError != null) {
            final String err = pendingAuthError;
            pendingAuthError = null;
            final String jsArg = JSONObject.quote(err);
            runOnUiThread(() -> webView.evaluateJavascript(
                    "(function(){ if (typeof window.__nativeGoogleSignInError === 'function') { window.__nativeGoogleSignInError(" + jsArg + "); } })()",
                    null
            ));
        }
    }

    private void setupStandaloneWebView() {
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
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pageLoaded = true;
                deliverPendingAuthToWebView();
            }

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
        public void startGoogleSignIn(String nonce) {
            runOnUiThread(() -> {
                try {
                    // فتح صفحة جسر Firebase الرسمية في المتصفح العادي (وليس Custom Tab)
                    // حتى تبقى نافذة اختيار حساب Google (signInWithPopup) متصلة وتعود فوراً للتطبيق المستقل
                    Uri uri = Uri.parse(APK_AUTH_URL);
                    String[] preferred = new String[]{"com.android.chrome", "com.chrome.beta", "com.sec.android.app.sbrowser"};
                    boolean launched = false;

                    for (String pkg : preferred) {
                        try {
                            Intent browserIntent = new Intent(Intent.ACTION_VIEW, uri);
                            browserIntent.setPackage(pkg);
                            browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(browserIntent);
                            launched = true;
                            break;
                        } catch (Exception ignored) {
                        }
                    }

                    if (!launched) {
                        Intent fallback = new Intent(Intent.ACTION_VIEW, uri);
                        fallback.addCategory(Intent.CATEGORY_BROWSABLE);
                        fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(fallback);
                    }
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "تعذر فتح شاشة تسجيل دخول Google: " + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            });
        }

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
