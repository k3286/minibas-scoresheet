package jp.k3286.minibasscoresheet

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.JsResult
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.AdSize
import com.google.android.gms.ads.AdView
import com.google.android.gms.ads.MobileAds
import com.google.mlkit.common.MlKitException
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.sqrt
import org.json.JSONArray
import org.json.JSONObject

/**
 * バスケ スコアシート
 *
 * 単一 Activity + WebView の構成です。
 * スコアシート本体（入力 UI・公式シート描画・印刷用 CSS）は
 * assets/scoresheet/ 以下の HTML/CSS/JS で実装し、WebView では
 * できないことだけをブリッジで Android 側へ委ねます：
 * 印刷（PrintBridge）、音声認識（VoiceBridge）、ファイル保存
 * （SaveBridge）、メンバー表 OCR（OcrBridge）、バックアップ
 * 読み込み（BackupBridge）、画面のスリープ防止（ScreenBridge）、
 * シート共有（ShareBridge）、背景写真（BgBridge）、更新確認（UpdateBridge）。
 * データは WebView の localStorage に自動保存されます。
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private var voiceBridge: VoiceBridge? = null
    private var saveBridge: SaveBridge? = null
    private var ocrBridge: OcrBridge? = null
    private var backupBridge: BackupBridge? = null
    private var bgBridge: BgBridge? = null
    private var adView: AdView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        // targetSdk 35 以降はエッジツーエッジが強制され、adjustResize も
        // 効かないため、システムバーとキーボード（IME）のインセットを
        // ルートビューのパディングとして適用する。キーボード分を含めないと
        // WebView がキーボードの裏まで広がり、横向き入力時に入力欄が
        // キーボードに隠れてしまう（v1.96で修正。かんたん動画コーチv42と同じ方式）。
        val rootView = webView.parent as? View
        if (rootView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(rootView) { v, insets ->
                val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
                val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
                v.setPadding(
                    bars.left,
                    bars.top,
                    bars.right,
                    maxOf(bars.bottom, ime.bottom)
                )
                insets
            }
            ViewCompat.requestApplyInsets(rootView)
        }
        webView.webViewClient = WebViewClient()
        // JavaScript の confirm()/alert() を Android のダイアログで表示する。
        // これが無いと WebView では confirm() が常に false を返してしまい、
        // 確認が必要な操作（クォーター切替時のスコア確認、「新しい試合」、
        // 記録の削除など）がスマホでは一切できなくなる。
        webView.webChromeClient = object : WebChromeClient() {
            override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message)
                    .setPositiveButton("OK") { _, _ -> result?.confirm() }
                    .setNegativeButton("キャンセル") { _, _ -> result?.cancel() }
                    .setOnCancelListener { result?.cancel() }
                    .show()
                return true
            }
            override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message)
                    .setPositiveButton("OK") { _, _ -> result?.confirm() }
                    .setOnCancelListener { result?.confirm() }
                    .show()
                return true
            }
        }
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true // localStorage による自動保存
            builtInZoomControls = true
            displayZoomControls = false
            loadWithOverviewMode = true
            useWideViewPort = true
        }
        registerBridges()
        webView.addJavascriptInterface(AdBridge(this), "AndroidAd")
        webView.addJavascriptInterface(BillingBridge(this), "AndroidBilling")
        setupBannerAd()
        setupBilling()
        webView.loadUrl("file:///android_asset/scoresheet/index.html")
    }

    /** JS ブリッジをまとめて登録する（名前は JS 側 window.AndroidX と対応） */
    private fun registerBridges() {
        fun <T> register(name: String, bridge: T): T {
            webView.addJavascriptInterface(bridge as Any, name)
            return bridge
        }
        register("AndroidPrint", PrintBridge(this, webView))
        voiceBridge = register("AndroidVoice", VoiceBridge(this, webView))
        saveBridge = register("AndroidSave", SaveBridge(this, webView))
        ocrBridge = register("AndroidOcr", OcrBridge(this, webView))
        backupBridge = register("AndroidBackup", BackupBridge(this, webView))
        register("AndroidScreen", ScreenBridge(this))
        register("AndroidShare", ShareBridge(this))
        bgBridge = register("AndroidBg", BgBridge(this, webView))
        register("AndroidUpdate", UpdateBridge(this))
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == SaveBridge.REQUEST_CREATE_DOCUMENT) {
            saveBridge?.handleCreateDocumentResult(resultCode, data)
        }
        if (requestCode == OcrBridge.REQUEST_OCR_CAPTURE) {
            ocrBridge?.handleCaptureResult(resultCode)
        }
        if (requestCode == OcrBridge.REQUEST_OCR_PICK) {
            ocrBridge?.handlePickResult(resultCode, data)
        }
        if (requestCode == BackupBridge.REQUEST_PICK_BACKUP) {
            backupBridge?.handlePickResult(resultCode, data)
        }
        if (requestCode == BgBridge.REQUEST_PICK_BG) {
            bgBridge?.handlePickResult(resultCode, data)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == VoiceBridge.REQUEST_RECORD_AUDIO) {
            val granted = grantResults.isNotEmpty() &&
                grantResults[0] == PackageManager.PERMISSION_GRANTED
            if (granted) {
                voiceBridge?.startListening()
            } else {
                // 権限が拒否されたら JS 側へエラーとして伝える
                voiceBridge?.notifyError(VoiceBridge.ERROR_PERMISSION_DENIED)
            }
        }
    }

    /**
     * 画面下部に出す AdMob バナーを用意する。
     * 広告の初期化や読み込みに失敗しても、アプリ本体はそのまま使える。
     */
    private fun setupBannerAd() {
        try {
            MobileAds.initialize(this) { }
            val container = findViewById<FrameLayout>(R.id.adContainer)
            val banner = AdView(this)
            banner.adUnitId = BANNER_UNIT_ID
            val widthDp = (resources.displayMetrics.widthPixels /
                resources.displayMetrics.density).toInt()
            banner.setAdSize(
                AdSize.getCurrentOrientationAnchoredAdaptiveBannerAdSize(this, widthDp)
            )
            container.addView(
                banner,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    Gravity.CENTER
                )
            )
            adView = banner
            banner.loadAd(AdRequest.Builder().build())
        } catch (e: Exception) {
            // 広告が出なくても本体は止めない
            adView = null
        }
    }

    /** バナー枠ごと表示・非表示を切り替える（JS の AdBridge から呼ばれる） */
    fun setBannerVisible(visible: Boolean) {
        val show = visible && !adsRemoved
        runOnUiThread {
            val container = findViewById<FrameLayout>(R.id.adContainer)
            container.visibility = if (show) View.VISIBLE else View.GONE
            if (show) adView?.resume() else adView?.pause()
        }
    }

    override fun onPause() {
        adView?.pause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        adView?.resume()
    }

    override fun onDestroy() {
        voiceBridge?.release()
        adView?.destroy()
        adView = null
        billingClient?.endConnection()
        billingClient = null
        super.onDestroy()
    }

    companion object {
        // AdMob バナー広告ユニットID
        private const val BANNER_UNIT_ID = "ca-app-pub-9693378212132122/9413801951"
        // 広告を消す買い切り商品ID（Play Console に同IDで登録する）
        private const val REMOVE_ADS_PRODUCT_ID = "remove_ads"
        private const val PREFS_NAME = "scoresheet_prefs"
        private const val PREF_ADS_REMOVED = "ads_removed"
    }


    /* ---------- 広告を消す買い切り（Google Play Billing） ----------
       商品IDは REMOVE_ADS_PRODUCT_ID。Play Console に同IDの買い切り商品を
       登録するまでは購入画面は開かず、案内メッセージだけ出す（落ちない）。
       購入状態は起動時に queryPurchases で確認し、結果を JS へ通知する。
       前回購入済みだった場合は SharedPreferences のキャッシュで
       起動直後から広告を出さない。 */
    private var billingClient: BillingClient? = null
    private var adsRemoved: Boolean = false
    private var removeAdsProduct: ProductDetails? = null

    private fun setupBilling() {
        adsRemoved = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(PREF_ADS_REMOVED, false)
        if (adsRemoved) setBannerVisible(false)
        try {
            val client = BillingClient.newBuilder(this)
                .setListener { result, purchases ->
                    if (result.responseCode ==
                        BillingClient.BillingResponseCode.OK &&
                        purchases != null
                    ) {
                        purchases.forEach { handlePurchase(it) }
                    } else if (result.responseCode ==
                        BillingClient.BillingResponseCode.USER_CANCELED
                    ) {
                        // キャンセルも知らせる（JS側の処理中表示を終わらせるため）
                        notifyBillingMessage("購入をキャンセルしました。")
                    } else {
                        notifyBillingMessage("購入手続きが完了しませんでした。時間をおいてお試しください。")
                    }
                }
                .enablePendingPurchases(
                    PendingPurchasesParams.newBuilder()
                        .enableOneTimeProducts().build()
                )
                .build()
            billingClient = client
            connectBilling { queryRemoveAdsState() }
        } catch (e: Exception) {
            // 課金が使えなくても本体は止めない
            billingClient = null
        }
    }

    private fun connectBilling(onFail: () -> Unit = {}, onReady: () -> Unit) {
        val client = billingClient
        if (client == null) { onFail(); return }
        if (client.isReady) { onReady(); return }
        client.startConnection(object :
            BillingClientStateListener {
            override fun onBillingSetupFinished(
                result: BillingResult
            ) {
                if (result.responseCode ==
                    BillingClient.BillingResponseCode.OK
                ) onReady() else onFail()
            }
            override fun onBillingServiceDisconnected() { /* 次回操作時に再接続 */ }
        })
    }

    /**
     * 購入状態と商品価格を確認して JS へ通知する（起動時・復元時）。
     * reportRestore=true（「購入を復元」ボタン）のときは、確認が終わってから
     * 結果（復元できた／購入が見つからない／確認できない理由）を必ず知らせる。
     */
    private fun queryRemoveAdsState(reportRestore: Boolean = false) {
        val client = billingClient
        if (client == null) {
            if (reportRestore) notifyBillingMessage(
                "購入状態を確認できませんでした。アプリを再起動してお試しください。")
            return
        }
        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.INAPP)
            .build()
        client.queryPurchasesAsync(params) { result, purchases ->
            if (result.responseCode ==
                BillingClient.BillingResponseCode.OK
            ) {
                val owned = purchases.any {
                    it.products.contains(REMOVE_ADS_PRODUCT_ID) &&
                        it.purchaseState ==
                        Purchase.PurchaseState.PURCHASED
                }
                purchases.forEach { handlePurchase(it) }
                if (!owned) setAdsRemoved(false)
                if (reportRestore) notifyBillingMessage(
                    if (owned)
                        "購入を復元しました。広告は表示されません。"
                    else
                        "購入が見つかりませんでした。このGoogleアカウントでの購入履歴がありません。"
                )
            } else if (reportRestore) {
                notifyBillingMessage(
                    "購入状態を確認できませんでした。" +
                        billingErrorHint(result.responseCode) +
                        "時間をおいてお試しください。"
                )
            }
        }
        val productParams = QueryProductDetailsParams.newBuilder()
            .setProductList(listOf(
                QueryProductDetailsParams.Product.newBuilder()
                    .setProductId(REMOVE_ADS_PRODUCT_ID)
                    .setProductType(BillingClient.ProductType.INAPP)
                    .build()
            )).build()
        client.queryProductDetailsAsync(productParams) { result, details ->
            if (result.responseCode ==
                BillingClient.BillingResponseCode.OK
            ) {
                removeAdsProduct = details.productDetailsList.firstOrNull()
                val price = removeAdsProduct?.oneTimePurchaseOfferDetailsList?.firstOrNull()?.formattedPrice
                if (price != null) {
                    runOnUiThread {
                        webView.evaluateJavascript(
                            "window.__onRemoveAdsPrice && window.__onRemoveAdsPrice(" +
                                JSONObject.quote(price) + ")", null
                        )
                    }
                }
            }
        }
    }

    /** 課金エラーの理由を、利用者に分かる短い言葉にする */
    private fun billingErrorHint(code: Int): String = when (code) {
        BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE,
        BillingClient.BillingResponseCode.NETWORK_ERROR ->
            "通信できませんでした。"
        BillingClient.BillingResponseCode.BILLING_UNAVAILABLE ->
            "この端末ではGoogle Playの購入を利用できません。"
        BillingClient.BillingResponseCode.USER_CANCELED ->
            "キャンセルされました。"
        else -> ""
    }

    private fun handlePurchase(purchase: Purchase) {
        if (!purchase.products.contains(REMOVE_ADS_PRODUCT_ID)) return
        if (purchase.purchaseState !=
            Purchase.PurchaseState.PURCHASED
        ) return
        setAdsRemoved(true)
        if (!purchase.isAcknowledged) {
            val ackParams = AcknowledgePurchaseParams
                .newBuilder().setPurchaseToken(purchase.purchaseToken).build()
            billingClient?.acknowledgePurchase(ackParams) { }
        }
    }

    private fun setAdsRemoved(removed: Boolean) {
        adsRemoved = removed
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit().putBoolean(PREF_ADS_REMOVED, removed).apply()
        runOnUiThread {
            if (removed) setBannerVisible(false)
            webView.evaluateJavascript(
                "window.__onAdsRemoved && window.__onAdsRemoved(" + removed + ")", null
            )
        }
    }

    private fun notifyBillingMessage(msg: String) {
        runOnUiThread {
            webView.evaluateJavascript(
                "window.__onBillingMessage && window.__onBillingMessage(" +
                    JSONObject.quote(msg) + ")", null
            )
        }
    }

    /** 「広告を消す」ボタンから呼ばれる。商品未登録・接続不可でも落ちない */
    fun buyRemoveAds() {
        if (adsRemoved) {
            setAdsRemoved(true)
            notifyBillingMessage("購入済みです。広告は表示されません。")
            return
        }
        connectBilling(onFail = {
            notifyBillingMessage("現在購入できません。時間をおいてお試しください。")
        }) {
            val client = billingClient
            val product = removeAdsProduct
            if (client == null || product == null) {
                // 商品が未登録、または価格取得がまだの場合
                queryRemoveAdsState()
                notifyBillingMessage("現在購入できません。時間をおいてお試しください。")
                return@connectBilling
            }
            val flowParams = BillingFlowParams.newBuilder()
                .setProductDetailsParamsList(listOf(
                    BillingFlowParams.ProductDetailsParams
                        .newBuilder().setProductDetails(product).build()
                )).build()
            runOnUiThread { client.launchBillingFlow(this, flowParams) }
        }
    }

    /** 「購入を復元」ボタンから呼ばれる */
    fun restorePurchases() {
        connectBilling(onFail = {
            notifyBillingMessage("購入状態を確認できませんでした。時間をおいてお試しください。")
        }) {
            queryRemoveAdsState(reportRestore = true)
        }
    }

    /**
     * JavaScript 側の window.AndroidBilling.buyRemoveAds() /
     * restorePurchases() から呼ばれるブリッジ。
     */
    class BillingBridge(private val context: Context) {
        @JavascriptInterface
        fun buyRemoveAds() {
            (context as? MainActivity)?.buyRemoveAds()
        }
        @JavascriptInterface
        fun restorePurchases() {
            (context as? MainActivity)?.restorePurchases()
        }
    }

    /**
     * JavaScript 側の window.AndroidAd.setBannerVisible(true/false) から呼ばれ、
     * バナー広告枠の表示・非表示を切り替えるブリッジ。
     * 試合情報タブと設定タブ（試合一覧画面含む）のときだけ true が来る。
     * 記録・修正・スコアシート・選手登録タブでは隠す。
     */
    class AdBridge(private val context: Context) {
        @JavascriptInterface
        fun setBannerVisible(visible: Boolean) {
            (context as? MainActivity)?.setBannerVisible(visible)
        }
    }

    /**
     * JavaScript 側の window.AndroidPrint.printSheet() から呼ばれ、
     * WebView の内容（印刷用 CSS で公式シートのみ表示）を
     * Android 標準の印刷ダイアログ（A4）へ渡します。
     */
    class PrintBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        @JavascriptInterface
        fun printSheet() {
            (context as? Activity)?.runOnUiThread {
                val printManager =
                    context.getSystemService(Context.PRINT_SERVICE) as PrintManager
                val adapter = webView.createPrintDocumentAdapter("バスケ スコアシート")
                val attributes = PrintAttributes.Builder()
                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                    .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                    .build()
                printManager.print("バスケ スコアシート", adapter, attributes)
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidVoice.startRecognition() から呼ばれ、
     * Android 標準の音声認識（SpeechRecognizer）で日本語の発話を取得し、
     * 結果を window.onVoiceResult(text) / window.onVoiceError(code) で返す。
     * WebView 単体では音声認識が動かないためのネイティブブリッジ。
     * 記録タブのトグル式音声入力に合わせて、停止（stopRecognition）と
     * 振動フィードバック（vibrate）も提供する。
     *
     * 権限要求は framework の Activity.requestPermissions
     * （API 23+、minSdk 26 なので問題なし）を使う。
     */
    class VoiceBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            const val REQUEST_RECORD_AUDIO = 1001
            const val ERROR_PERMISSION_DENIED = -1
            const val ERROR_RECOGNIZER_UNAVAILABLE = -2
        }

        private var recognizer: SpeechRecognizer? = null

        @JavascriptInterface
        fun startRecognition() {
            val activity = context as? Activity ?: return
            // SpeechRecognizer の生成・開始と権限要求はメインスレッドで行う
            activity.runOnUiThread {
                if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED
                ) {
                    startListening()
                } else {
                    activity.requestPermissions(
                        arrayOf(Manifest.permission.RECORD_AUDIO),
                        REQUEST_RECORD_AUDIO
                    )
                }
            }
        }

        /**
         * JavaScript 側から認識を止める（記録タブで聞き取りを終了したとき）。
         * 認識済みの結果は既に JS へ渡っている前提で、進行中の発話は破棄する。
         */
        @JavascriptInterface
        fun stopRecognition() {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                destroyRecognizer()
            }
        }

        /**
         * 振動フィードバック。navigator.vibrate は Android WebView では
         * true を返すのに実際には振動しないことがあるため、アプリ内では
         * JavaScript 側から常にこちらを使う（聞き取り開始時と記録成功時）。
         *
         * Vibrator の取得は、API 31+ では VibratorManager 経由にする
         * （旧来の VIBRATOR_SERVICE 経由は端末によって確実でないため）。
         * あわせて hasVibrator() でモーターの有無を確認してから鳴らす。
         */
        @JavascriptInterface
        fun vibrate(ms: Long) {
            try {
                val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE)
                        as? VibratorManager)?.defaultVibrator
                } else {
                    @Suppress("DEPRECATION")
                    context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                } ?: return
                if (!vibrator.hasVibrator()) return
                // minSdk 26（Android O）以降なので VibrationEffect が使える
                vibrator.vibrate(
                    VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE)
                )
            } catch (e: Exception) {
                // 振動できない端末では何もしない
            }
        }

        /** 権限が許可された状態で認識を開始する。メインスレッドで呼ぶこと。 */
        fun startListening() {
            val activity = context as? Activity ?: return
            if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
                notifyError(ERROR_RECOGNIZER_UNAVAILABLE)
                return
            }
            // 認識中にもう一度呼ばれた場合は、前の認識を破棄してやり直す
            destroyRecognizer()
            val r = SpeechRecognizer.createSpeechRecognizer(activity)
            recognizer = r
            r.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}

                override fun onError(error: Int) {
                    notifyError(error)
                }

                override fun onResults(results: Bundle?) {
                    val texts =
                        results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val text = texts?.firstOrNull().orEmpty()
                    if (text.isNotEmpty()) {
                        notifyResult(text)
                    } else {
                        notifyError(SpeechRecognizer.ERROR_NO_MATCH)
                    }
                }
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                )
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ja-JP")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            }
            try {
                r.startListening(intent)
            } catch (e: Exception) {
                notifyError(ERROR_RECOGNIZER_UNAVAILABLE)
            }
        }

        /** Activity 破棄時に認識を止めてリソースを解放する */
        fun release() {
            destroyRecognizer()
        }

        private fun destroyRecognizer() {
            try {
                recognizer?.cancel()
                recognizer?.destroy()
            } catch (e: Exception) {
                // 破棄時の例外は無視する
            }
            recognizer = null
        }

        private fun notifyResult(text: String) {
            notifyJs(context, webView, "onVoiceResult", JSONObject.quote(text))
        }

        fun notifyError(code: Int) {
            notifyJs(context, webView, "onVoiceError", code.toString())
        }
    }

    /**
     * JavaScript 側の window.AndroidSave.saveFile(base64, fileName, mimeType) から呼ばれ、
     * ACTION_CREATE_DOCUMENT（SAF）を起動して、ユーザーが選んだ保存先へ
     * 書き込むためのブリッジ。画像・PDF・バックアップの保存はこの経路で行う。
     *
     * 保存待ちのバイト列はメモリではなくキャッシュ領域のファイル
     * （cacheDir/save-pending/pending.bin）に置き、ファイル名は
     * SharedPreferences に残す。保存先を選んでいる間に Activity が
     * 再生成されたりプロセスが落とされたりしても、戻ってきたときに
     * データが失われて「保存に失敗しました」にならないようにするため
     * （以前はメモリ保持だけだった。v1.98で修正）。
     * 結果は理由つき Toast で知らせ、あわせて
     * window.onSaveResult(ok, reason) も呼ぶ。
     */
    class SaveBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            // VoiceBridge の REQUEST_RECORD_AUDIO(1001) と衝突しない値
            const val REQUEST_CREATE_DOCUMENT = 1002
            private const val PREFS_NAME = "save-pending"
            private const val KEY_NAME = "fileName"
            private const val KEY_MIME = "mimeType"
        }

        private fun pendingFile(): File =
            File(File(context.cacheDir, "save-pending"), "pending.bin")

        private fun prefs() =
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

        private fun pendingName(): String = prefs().getString(KEY_NAME, "") ?: ""

        private fun clearPending() {
            try { pendingFile().delete() } catch (e: Exception) { /* 消せなくても次回上書きされる */ }
            prefs().edit().remove(KEY_NAME).remove(KEY_MIME).commit()
        }

        @JavascriptInterface
        fun saveFile(base64Data: String, fileName: String, mimeType: String) {
            val activity = context as? Activity ?: return
            val safeName = fileName.replace(Regex("[/\\\\]"), "_").trim()
                .ifEmpty { "scoresheet" }
            val safeMime = mimeType.trim().ifEmpty { "*/*" }
            val bytes = try {
                if (base64Data.isBlank()) throw IllegalArgumentException("empty")
                Base64.decode(base64Data, Base64.DEFAULT)
            } catch (e: Exception) {
                notifyResult(false, true, "保存するデータの読み取りに失敗しました")
                return
            }
            if (bytes.isEmpty()) {
                notifyResult(false, true, "保存するデータが空でした")
                return
            }
            // 保存先選択中に Activity 再生成・プロセス終了が起きても
            // 失われないよう、先にファイルへ退避してから画面を開く
            try {
                val file = pendingFile()
                file.parentFile?.mkdirs()
                file.writeBytes(bytes)
                check(file.length() == bytes.size.toLong()) { "size mismatch" }
                prefs().edit()
                    .putString(KEY_NAME, safeName)
                    .putString(KEY_MIME, safeMime)
                    .commit()
            } catch (e: Exception) {
                clearPending()
                notifyResult(false, true, "保存の準備に失敗しました（${errorTag(e)}）")
                return
            }
            // startActivityForResult はメインスレッドから呼ぶ
            activity.runOnUiThread {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = safeMime
                    putExtra(Intent.EXTRA_TITLE, safeName)
                }
                try {
                    activity.startActivityForResult(intent, REQUEST_CREATE_DOCUMENT)
                } catch (e: Exception) {
                    clearPending()
                    notifyResult(false, true, "保存先を選ぶ画面を開けませんでした（${errorTag(e)}）")
                }
            }
        }

        /** ACTION_CREATE_DOCUMENT の結果を受け取り、選択された Uri へ書き込む */
        fun handleCreateDocumentResult(resultCode: Int, data: Intent?) {
            val uri = data?.data
            val name = pendingName()
            if (resultCode != Activity.RESULT_OK) {
                // ユーザーが保存先の選択をキャンセルした場合は Toast を出さない
                clearPending()
                notifyResult(false, false, "キャンセルされました", name)
                return
            }
            if (uri == null) {
                clearPending()
                notifyResult(false, true, "保存先が選ばれませんでした", name)
                return
            }
            // 書き込みはバックグラウンドスレッドで行う
            Thread {
                try {
                    val file = pendingFile()
                    if (!file.exists() || file.length() == 0L) {
                        throw IllegalStateException("pending data missing")
                    }
                    val bytes = file.readBytes()
                    writeToUri(uri, bytes)
                } catch (e: Exception) {
                    clearPending()
                    notifyResult(false, true, "保存先へ書き込めませんでした（${errorTag(e)}）", name)
                    return@Thread
                }
                clearPending()
                notifyResult(true, true, null, name)
            }.start()
        }

        /** Uri へ全バイトを書き込む。"wt"（切り詰めて書く）を優先し、
         *  対応していない保存先では通常モードで一度だけやり直す */
        private fun writeToUri(uri: Uri, bytes: ByteArray) {
            val resolver = context.contentResolver
            val out = try {
                resolver.openOutputStream(uri, "wt")
            } catch (e: IllegalArgumentException) {
                resolver.openOutputStream(uri)
            } ?: throw IllegalStateException("output stream is null")
            out.use {
                it.write(bytes)
                it.flush()
            }
        }

        private fun errorTag(e: Exception): String {
            val msg = (e.message ?: "").take(60)
            return if (msg.isEmpty()) e.javaClass.simpleName
            else e.javaClass.simpleName + ": " + msg
        }

        private fun notifyResult(
            ok: Boolean,
            showToast: Boolean,
            reason: String?,
            name: String = pendingName()
        ) {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                if (showToast) {
                    val msg = if (ok) {
                        if (name.isNotEmpty()) "保存しました：$name" else "保存しました"
                    } else {
                        "保存に失敗しました（${reason ?: "理由不明"}）"
                    }
                    Toast.makeText(
                        context, msg,
                        if (ok) Toast.LENGTH_SHORT else Toast.LENGTH_LONG
                    ).show()
                }
                notifyJs(
                    context, webView, "onSaveResult",
                    ok.toString() + ", " + JSONObject.quote(reason ?: "")
                )
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidBackup.pickBackup() から呼ばれ、
     * バックアップファイル（JSON）をドキュメントUIから選んでテキストとして読み、
     * window.onBackupFile(text) / window.onBackupError(code) で返すブリッジ。
     * 書き出しは SaveBridge（ACTION_CREATE_DOCUMENT）で共通化されている。
     */
    class BackupBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            // 1001=音声権限、1002=保存、1003/1004=OCR と衝突しない値
            const val REQUEST_PICK_BACKUP = 1005
            const val ERROR_CANCELLED = 1
            const val ERROR_OPEN_FAILED = 2
        }

        /** バックアップファイルをドキュメントUIから選ぶ */
        @JavascriptInterface
        fun pickBackup() {
            val activity = context as? Activity ?: return
            pickDocument(activity, "*/*", REQUEST_PICK_BACKUP) {
                notifyError(ERROR_OPEN_FAILED)
            }
        }

        /** ファイル選択の結果を受け取り、内容をテキストとして JS へ返す */
        fun handlePickResult(resultCode: Int, data: Intent?) {
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri == null) {
                notifyError(ERROR_CANCELLED)
                return
            }
            // 読み込みはバックグラウンドスレッドで行う
            Thread {
                var text: String? = null
                try {
                    context.contentResolver.openInputStream(uri)?.use { input ->
                        val bytes = input.readBytes()
                        // バックアップは小さい想定。異常に大きいファイルは弾く
                        if (bytes.size <= 32 * 1024 * 1024) {
                            text = String(bytes, Charsets.UTF_8)
                        }
                    }
                } catch (e: Exception) {
                    text = null
                }
                val t = text
                if (t != null) notifyFile(t) else notifyError(ERROR_OPEN_FAILED)
            }.start()
        }

        private fun notifyFile(text: String) {
            notifyJs(context, webView, "onBackupFile", JSONObject.quote(text))
        }

        private fun notifyError(code: Int) {
            notifyJs(context, webView, "onBackupError", code.toString())
        }
    }

    /**
     * JavaScript 側の window.AndroidBg.pickImage() から呼ばれ、写真を1枚選ばせて、
     * 背景用に縮小した JPEG を data URL として window.__bgPicked へ返します。
     * 選んだ写真は端末の外へ出ません（WebView の localStorage に保存されるだけ）。
     */
    class BgBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            // 1001=音声権限、1002=保存、1003/1004=OCR、1005=バックアップと衝突しない値
            const val REQUEST_PICK_BG = 1006
        }

        /** 背景用の写真をドキュメントUIから選ぶ */
        @JavascriptInterface
        fun pickImage() {
            val activity = context as? Activity ?: return
            // 選べなかった場合は何もしない（背景は現状のまま）
            pickDocument(activity, "image/*", REQUEST_PICK_BG) {}
        }

        /** 写真選択の結果を受け取り、縮小して JS へ返す */
        fun handlePickResult(resultCode: Int, data: Intent?) {
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri == null) {
                // キャンセルも知らせる（JS側の処理中表示を終わらせるため）
                notifyJs(context, webView, "__bgPicked", JSONObject.quote(""))
                return
            }
            Thread {
                var dataUrl: String? = null
                try {
                    // デコード時の縮小と EXIF の向き反映は共通処理に寄せる
                    val bitmap = decodeImageDownscaled(context.contentResolver, uri, 1280)
                    if (bitmap != null) {
                        val baos = ByteArrayOutputStream()
                        bitmap.compress(Bitmap.CompressFormat.JPEG, 82, baos)
                        dataUrl = "data:image/jpeg;base64," +
                            Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                    }
                } catch (e: Exception) {
                    dataUrl = null
                }
                val url = dataUrl
                // 失敗時も空文字で知らせて処理中表示を終わらせる
                notifyJs(context, webView, "__bgPicked", JSONObject.quote(url ?: ""))
            }.start()
        }
    }

    /**
     * JavaScript 側の window.AndroidScreen.setKeepScreenOn(true/false) から呼ばれ、
     * Activity の FLAG_KEEP_SCREEN_ON を切り替える（試合中のスリープ防止）。
     */
    class ScreenBridge(private val context: Context) {
        @JavascriptInterface
        fun setKeepScreenOn(on: Boolean) {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                if (on) {
                    activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidUpdate.openStorePage() から呼ばれ、
     * Google Play の自アプリページを開くブリッジ（更新のお知らせバナー用）。
     */
    class UpdateBridge(private val context: Context) {
        @JavascriptInterface
        fun openStorePage() {
            val activity = context as? Activity ?: return
            activity.runOnUiThread {
                val uri = Uri.parse(
                    "https://play.google.com/store/apps/details?id=" + activity.packageName
                )
                try {
                    activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
                } catch (e: Exception) {
                    // Play ストア／ブラウザが無い環境では何もしない
                }
            }
        }

        /**
         * JavaScript 側の window.AndroidUpdate.openUrl(url) から呼ばれ、
         * https のリンクをブラウザで開くブリッジ（設定タブのヘルプ等）。
         * https 以外は開かない。
         */
        @JavascriptInterface
        fun openUrl(url: String) {
            val activity = context as? Activity ?: return
            if (!url.startsWith("https://")) return
            activity.runOnUiThread {
                try {
                    activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                } catch (e: Exception) {
                    // ブラウザが無い環境では何もしない
                }
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidShare.shareFile(base64, fileName, mimeType) から呼ばれ、
     * 受け取ったファイルをキャッシュ領域に置いて FileProvider 経由で
     * ACTION_SEND の共有シートを開くブリッジ（LINE などへ直接送るため）。
     * ファイルは共有専用の一時置き場（cacheDir/share/<時刻>/）に書き、
     * 外部へは共有先アプリにだけ一時的な読み取り権限を渡す。
     * 前回の共有先がまだ読んでいる最中に同名ファイルを上書きしないよう、
     * 共有のたびに別のフォルダへ置く。失敗したら理由つきで知らせる。
     */
    class ShareBridge(private val context: Context) {
        @JavascriptInterface
        fun shareFile(base64Data: String, fileName: String, mimeType: String) {
            val activity = context as? Activity ?: return
            val safeName = fileName.replace(Regex("[/\\\\]"), "_").trim()
                .ifEmpty { "scoresheet" }
            val safeMime = mimeType.trim().ifEmpty { "*/*" }
            val bytes = try {
                if (base64Data.isBlank()) throw IllegalArgumentException("empty")
                Base64.decode(base64Data, Base64.DEFAULT)
            } catch (e: Exception) {
                toast(activity, "共有の準備に失敗しました（共有するデータの読み取りに失敗しました）")
                return
            }
            if (bytes.isEmpty()) {
                toast(activity, "共有の準備に失敗しました（共有するデータが空でした）")
                return
            }
            // ファイル書き込みはバックグラウンドスレッドで行う
            Thread {
                try {
                    val dir = File(
                        File(context.cacheDir, "share"),
                        System.currentTimeMillis().toString()
                    )
                    dir.mkdirs()
                    val file = File(dir, safeName)
                    file.writeBytes(bytes)
                    check(file.length() == bytes.size.toLong()) { "size mismatch" }
                    val uri = FileProvider.getUriForFile(
                        context, context.packageName + ".fileprovider", file
                    )
                    activity.runOnUiThread {
                        val intent = Intent(Intent.ACTION_SEND).apply {
                            type = safeMime
                            putExtra(Intent.EXTRA_STREAM, uri)
                            // 共有先が Uri を読めるよう、権限フラグと ClipData の両方で渡す
                            clipData = ClipData.newRawUri(safeName, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        try {
                            activity.startActivity(Intent.createChooser(intent, "共有"))
                        } catch (e: Exception) {
                            toast(
                                activity,
                                "共有できるアプリが見つかりませんでした（${e.javaClass.simpleName}）"
                            )
                        }
                    }
                } catch (e: Exception) {
                    toast(activity, "共有の準備に失敗しました（${e.javaClass.simpleName}）")
                }
            }.start()
        }

        private fun toast(activity: Activity, msg: String) {
            activity.runOnUiThread {
                Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
            }
        }
    }

    /**
     * JavaScript 側の window.AndroidOcr.capture() / pick() から呼ばれ、
     * メンバー表（紙）を撮影または写真から選んで、ML Kit の日本語テキスト認識
     * （モデル同梱版）で読み取り、行ごとのテキストと bounding box を
     * window.onOcrResult(json) / window.onOcrError(code) で返すブリッジ。
     * 認識は端末内で完結し、画像やテキストを外部へ送信しない。
     *
     * 流れは2段階に分かれる：
     * 1. 撮影／選択が終わると、画像をデコード時に縮小して読み込み（大きな
     *    カメラ写真をフル解像度でデコードするとメモリ不足で落ちるため）、
     *    プレビューを window.onOcrImageReady(json) で JS へ渡す。JS 側は
     *    範囲選択画面（写真の上でメンバー表の範囲を枠で選ぶ）を出す。
     * 2. JS から recognizeFull()（全体）または recognizeRegion(...)（範囲）
     *    が呼ばれたら、その画像／切り出し範囲だけを OCR にかける。
     *    キャンセル時は cancelImage() で保持中の画像を破棄する。
     *
     * 撮影は MediaStore に作った空エントリの Uri を EXTRA_OUTPUT に渡す方式で、
     * FileProvider も CAMERA 権限も不要（撮影はカメラアプリへ委譲する）。
     */
    class OcrBridge(
        private val context: Context,
        private val webView: WebView
    ) {
        companion object {
            // 1001=音声権限、1002=保存（SAF）と衝突しない値
            const val REQUEST_OCR_CAPTURE = 1003
            const val REQUEST_OCR_PICK = 1004
            const val ERROR_CANCELLED = 1
            const val ERROR_OPEN_FAILED = 2
            const val ERROR_RECOGNITION_FAILED = 3
            const val ERROR_NO_APP = 4
            // OCR 用に読み込む画像の長い辺の上限（px）。文字が読める解像度を
            // 保ちつつ、メモリ不足で落ちない大きさに収める
            const val OCR_MAX_SIDE = 3000
            // OCR 前処理で拡大する目安の幅（px）。これより狭い画像は
            // 文字が小さくて読みにくいので、長辺 OCR_MAX_SIDE を上限に拡大する
            const val OCR_MIN_WIDTH = 1500
            // 前処理後の画像の画素数の上限。長辺だけでは正方形に近い
            // 画像でメモリを使いすぎるため、面積でも頭打ちにする
            const val OCR_MAX_PIXELS = 8_000_000L
            // 範囲選択画面のプレビュー画像の長い辺の上限（px）
            const val PREVIEW_MAX_SIDE = 1200
            // これより小さい範囲指定は全体の読み取りとして扱う（割合）
            const val MIN_REGION_RATIO = 0.05
        }

        private var pendingCaptureUri: Uri? = null

        // 範囲選択待ちの画像（デコード・縮小・向き反映済み）と、その
        // 受け渡しを守るロック。認識に渡した時点で所有権が移り、
        // 認識側が解放まで責任を持つ
        private val imageLock = Object()
        private var pendingBitmap: Bitmap? = null

        /** カメラアプリを起動してメンバー表を撮影する */
        @JavascriptInterface
        fun capture() {
            val activity = context as? Activity ?: return
            // startActivityForResult と MediaStore への登録はメインスレッドで行う
            activity.runOnUiThread {
                val uri = createCaptureUri()
                if (uri == null) {
                    notifyError(ERROR_OPEN_FAILED)
                    return@runOnUiThread
                }
                pendingCaptureUri = uri
                val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                    putExtra(MediaStore.EXTRA_OUTPUT, uri)
                    addFlags(
                        Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                            Intent.FLAG_GRANT_READ_URI_PERMISSION
                    )
                }
                try {
                    activity.startActivityForResult(intent, REQUEST_OCR_CAPTURE)
                } catch (e: Exception) {
                    deletePendingCapture()
                    notifyError(ERROR_NO_APP)
                }
            }
        }

        /** 写真（画像ファイル）をドキュメントUIから選ぶ */
        @JavascriptInterface
        fun pick() {
            val activity = context as? Activity ?: return
            pickDocument(activity, "image/*", REQUEST_OCR_PICK) {
                notifyError(ERROR_NO_APP)
            }
        }

        /** 範囲選択画面で「写真全体で読み取る」が選ばれたとき */
        @JavascriptInterface
        fun recognizeFull() {
            val bitmap = takePendingBitmap()
            if (bitmap == null) {
                notifyError(ERROR_OPEN_FAILED)
                return
            }
            startRecognition(bitmap, null)
        }

        /**
         * 範囲選択画面で「この範囲で読み取る」が選ばれたとき。
         * 座標は画像に対する割合（0〜1）で受け取り、その範囲だけを
         * 切り出して OCR にかける。切り出し元の全体画像は認識後に解放する。
         */
        @JavascriptInterface
        fun recognizeRegion(left: Double, top: Double, right: Double, bottom: Double) {
            val master = takePendingBitmap()
            if (master == null) {
                notifyError(ERROR_OPEN_FAILED)
                return
            }
            val l = left.coerceIn(0.0, 1.0)
            val t = top.coerceIn(0.0, 1.0)
            val r = right.coerceIn(0.0, 1.0)
            val b = bottom.coerceIn(0.0, 1.0)
            // 範囲が小さすぎる場合は全体の読み取りとして扱う
            if (r - l < MIN_REGION_RATIO || b - t < MIN_REGION_RATIO) {
                startRecognition(master, null)
                return
            }
            val x = (master.width * l).toInt().coerceIn(0, master.width - 1)
            val y = (master.height * t).toInt().coerceIn(0, master.height - 1)
            val w = (master.width * (r - l)).toInt().coerceIn(1, master.width - x)
            val h = (master.height * (b - t)).toInt().coerceIn(1, master.height - y)
            val cropped = try {
                Bitmap.createBitmap(master, x, y, w, h)
            } catch (e: Throwable) {
                null
            }
            if (cropped == null || cropped === master) {
                startRecognition(master, null)
            } else {
                startRecognition(cropped, master)
            }
        }

        /** 範囲選択画面でキャンセルされたとき：保持中の画像を破棄する */
        @JavascriptInterface
        fun cancelImage() {
            discardPendingBitmap()
        }

        /** 撮影結果を受け取り、撮影された画像を範囲選択へ進める */
        fun handleCaptureResult(resultCode: Int) {
            val uri = pendingCaptureUri
            pendingCaptureUri = null
            if (resultCode != Activity.RESULT_OK || uri == null) {
                // 空エントリが端末に残らないよう掃除してからキャンセルを伝える
                if (uri != null) {
                    try {
                        context.contentResolver.delete(uri, null, null)
                    } catch (e: Exception) {
                        // 掃除に失敗しても無視する
                    }
                }
                notifyError(ERROR_CANCELLED)
                return
            }
            prepareImage(uri)
        }

        /** 写真選択の結果を受け取り、選ばれた画像を範囲選択へ進める */
        fun handlePickResult(resultCode: Int, data: Intent?) {
            val uri = data?.data
            if (resultCode != Activity.RESULT_OK || uri == null) {
                notifyError(ERROR_CANCELLED)
                return
            }
            prepareImage(uri)
        }

        /** 撮影先として MediaStore に空の画像エントリを作る */
        private fun createCaptureUri(): Uri? {
            val values = ContentValues().apply {
                put(
                    MediaStore.Images.Media.DISPLAY_NAME,
                    "member_" + System.currentTimeMillis() + ".jpg"
                )
                put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                if (Build.VERSION.SDK_INT >= 29) {
                    put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_PICTURES + "/MinibasScoresheet"
                    )
                }
            }
            return try {
                context.contentResolver.insert(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values
                )
            } catch (e: Exception) {
                null
            }
        }

        private fun deletePendingCapture() {
            val uri = pendingCaptureUri
            pendingCaptureUri = null
            if (uri != null) {
                try {
                    context.contentResolver.delete(uri, null, null)
                } catch (e: Exception) {
                    // 掃除に失敗しても無視する
                }
            }
        }

        /**
         * 撮影／選択された画像を読み込み、範囲選択画面用のプレビューを JS へ渡す。
         * 画像はデコード時に縮小して読み込む（フル解像度のままデコードすると、
         * 大きなカメラ写真ではメモリ不足でアプリが落ちてしまうため）。
         * 読み込みはバックグラウンドスレッドで行う。
         */
        private fun prepareImage(uri: Uri) {
            Thread {
                val bitmap = decodeImageDownscaled(
                    context.contentResolver, uri, OCR_MAX_SIDE
                )
                if (bitmap == null) {
                    notifyError(ERROR_OPEN_FAILED)
                    return@Thread
                }
                val preview = makePreviewDataUrl(bitmap)
                if (preview == null) {
                    // プレビューが作れなければ、範囲選択を挟まず全体を読み取る
                    startRecognition(bitmap, null)
                    return@Thread
                }
                setPendingBitmap(bitmap)
                notifyImageReady(preview, bitmap.width, bitmap.height)
            }.start()
        }

        /** 範囲選択待ちの画像を差し替える（前の画像は解放する） */
        private fun setPendingBitmap(bitmap: Bitmap) {
            synchronized(imageLock) {
                pendingBitmap?.let { recycleQuietly(it) }
                pendingBitmap = bitmap
            }
        }

        /** 保持中の画像の所有権を取り出す（取り出した側が解放まで責任を持つ） */
        private fun takePendingBitmap(): Bitmap? {
            synchronized(imageLock) {
                val bitmap = pendingBitmap
                pendingBitmap = null
                return bitmap
            }
        }

        private fun discardPendingBitmap() {
            takePendingBitmap()?.let { recycleQuietly(it) }
        }

        private fun recycleQuietly(bitmap: Bitmap) {
            try {
                if (!bitmap.isRecycled) bitmap.recycle()
            } catch (t: Throwable) {
                // 解放時の例外は無視する
            }
        }

        /** 範囲選択画面に表示するプレビュー（JPEG の data URL）を作る */
        private fun makePreviewDataUrl(bitmap: Bitmap): String? {
            var scaled: Bitmap? = null
            return try {
                val longest = maxOf(bitmap.width, bitmap.height)
                val previewBitmap = if (longest > PREVIEW_MAX_SIDE) {
                    val scale = PREVIEW_MAX_SIDE.toFloat() / longest
                    val created = Bitmap.createScaledBitmap(
                        bitmap,
                        (bitmap.width * scale).toInt().coerceAtLeast(1),
                        (bitmap.height * scale).toInt().coerceAtLeast(1),
                        true
                    )
                    scaled = created
                    created
                } else {
                    bitmap
                }
                val baos = ByteArrayOutputStream()
                previewBitmap.compress(Bitmap.CompressFormat.JPEG, 80, baos)
                "data:image/jpeg;base64," +
                    Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
            } catch (t: Throwable) {
                null
            } finally {
                val s = scaled
                if (s != null && s !== bitmap) recycleQuietly(s)
            }
        }

        /**
         * OCR 前処理：暗い写真・小さい文字でも読み取りやすくする。
         * 選手表を範囲選択しても文字が小さい場合や、暗い場所で斜めに
         * 撮った表では、そのままでは ML Kit がほとんど読めないことが
         * あるため、認識の直前に次を行う。
         * - 幅が 1500px 未満なら拡大する（最大2倍。ただし拡大後の長辺は
         *   3000px・画素数は OCR_MAX_PIXELS までとし、メモリを使いすぎない。
         *   元画像が上限を超える場合は上限に収まるよう縮小する）
         * - グレースケール化＋コントラスト強調（紙と文字の明暗差を広げる）
         * 失敗したら元の画像をそのまま返す（例外は外へ出さない）。
         * 返した画像が元と別物なら、呼び出し側で解放すること。
         */
        private fun preprocessForOcr(src: Bitmap): Bitmap {
            return try {
                val longSide = maxOf(src.width, src.height)
                var scale = if (src.width >= OCR_MIN_WIDTH) 1f else minOf(
                    2f,
                    OCR_MIN_WIDTH.toFloat() / src.width
                )
                // 長辺と画素数の上限に収める（拡大・縮小のどちらでも効かせる）
                scale = minOf(scale, OCR_MAX_SIDE.toFloat() / longSide)
                val pixels = src.width.toLong() * src.height.toLong()
                val pixelScale = sqrt(
                    OCR_MAX_PIXELS.toDouble() / pixels.toDouble()
                ).toFloat()
                scale = minOf(scale, pixelScale)
                val w = (src.width * scale).toInt().coerceAtLeast(1)
                val h = (src.height * scale).toInt().coerceAtLeast(1)
                val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                val cm = ColorMatrix()
                cm.setSaturation(0f)
                val contrast = 1.4f
                val translate = (-0.5f * contrast + 0.5f) * 255f
                cm.postConcat(ColorMatrix(floatArrayOf(
                    contrast, 0f, 0f, 0f, translate,
                    0f, contrast, 0f, 0f, translate,
                    0f, 0f, contrast, 0f, translate,
                    0f, 0f, 0f, 1f, 0f
                )))
                val paint = Paint(Paint.FILTER_BITMAP_FLAG)
                paint.colorFilter = ColorMatrixColorFilter(cm)
                Canvas(out).drawBitmap(src, null, Rect(0, 0, w, h), paint)
                out
            } catch (t: Throwable) {
                src
            }
        }

        /**
         * ML Kit（日本語・モデル同梱版）で文字認識し、結果を JS へ返す。
         * target が認識対象、extra は認識後に一緒に解放する画像（範囲指定時の
         * 切り出し元の全体画像）。どちらの解放もこのメソッドが引き受ける。
         * 例外（OutOfMemoryError などの Error を含む）はすべてエラー通知に
         * 落とし、アプリは落とさない。
         *
         * 前処理した画像と元の画像（前処理なし）の両方で認識し、読み取れた
         * 行が多い方を採用する。前処理が原因で認識自体が失敗する端末・画像
         * でも、従来どおりの読み取りで拾えるようにするため。
         */
        private fun startRecognition(target: Bitmap, extra: Bitmap?) {
            val prepared = preprocessForOcr(target)
            if (prepared === target) {
                recognizeOnce(target) { ok, json, detail ->
                    finishRecognition(target, extra, prepared, if (ok) json else null, detail)
                }
                return
            }
            // 前処理あり／なしの両方で認識し、読み取れた行が多い方を採用する。
            // どちらか一方で認識自体が失敗しても、もう一方で拾えるようにする
            // （逐次実行なので、同時に保持する画像は増えない）。
            recognizeOnce(prepared) { preparedOk, preparedJson, preparedDetail ->
                recognizeOnce(target) { originalOk, originalJson, originalDetail ->
                    val best = when {
                        preparedOk && originalOk ->
                            if (lineCount(originalJson) > lineCount(preparedJson)) {
                                originalJson
                            } else {
                                preparedJson
                            }
                        preparedOk -> preparedJson
                        originalOk -> originalJson
                        else -> null
                    }
                    finishRecognition(target, extra, prepared, best, originalDetail ?: preparedDetail)
                }
            }
        }

        /** 認識結果JSONの行数（比較用。読めなければ0） */
        private fun lineCount(json: String?): Int {
            if (json == null) return 0
            return try {
                JSONObject(json).optJSONArray("lines")?.length() ?: 0
            } catch (t: Throwable) {
                0
            }
        }

        /**
         * 画像1枚を認識する。結果は (成功か, 行JSON) で1回だけ返す。
         * 画像の解放は呼び出し側の責任（ここでは解放しない）。
         */
        private fun recognizeOnce(
            bitmap: Bitmap,
            done: (Boolean, String?, String?) -> Unit
        ) {
            var recognizer: TextRecognizer? = null
            val finished = AtomicBoolean(false)
            fun finish(ok: Boolean, json: String?, detail: String? = null) {
                if (!finished.compareAndSet(false, true)) return
                try {
                    recognizer?.close()
                } catch (e: Throwable) {
                    // クローズ時の例外は無視する
                }
                done(ok, json, detail)
            }
            try {
                val image = InputImage.fromBitmap(bitmap, 0)
                val r = TextRecognition.getClient(
                    JapaneseTextRecognizerOptions.Builder().build()
                )
                recognizer = r
                r.process(image)
                    .addOnSuccessListener { visionText ->
                        finish(true, buildLinesJson(visionText))
                    }
                    .addOnFailureListener { e -> finish(false, null, errorTag(e)) }
            } catch (t: Throwable) {
                finish(false, null, errorTag(t))
            }
        }

        /** 例外の種類を短い符号にする（エラー表示の切り分け用） */
        private fun errorTag(t: Throwable): String {
            val name = t.javaClass.simpleName
            val code = (t as? MlKitException)?.errorCode
            return if (code != null) name + "/" + code else name
        }

        /** 認識の後始末：画像を解放してから結果（またはエラー）を JS へ返す */
        private fun finishRecognition(
            target: Bitmap,
            extra: Bitmap?,
            prepared: Bitmap,
            json: String?,
            detail: String? = null
        ) {
            if (prepared !== target) recycleQuietly(prepared)
            recycleQuietly(target)
            if (extra != null && extra !== target) recycleQuietly(extra)
            if (json != null) notifyResult(json)
            else notifyError(ERROR_RECOGNITION_FAILED, detail)
        }

        /** 認識結果を行単位（テキスト＋bounding box）の JSON にする */
        private fun buildLinesJson(visionText: Text): String {
            val lines = JSONArray()
            for (block in visionText.textBlocks) {
                for (line in block.lines) {
                    val box = line.boundingBox
                    val obj = JSONObject()
                    obj.put("text", line.text)
                    obj.put("left", box?.left ?: 0)
                    obj.put("top", box?.top ?: 0)
                    obj.put("right", box?.right ?: 0)
                    obj.put("bottom", box?.bottom ?: 0)
                    lines.put(obj)
                }
            }
            val root = JSONObject()
            root.put("lines", lines)
            return root.toString()
        }

        private fun notifyImageReady(previewDataUrl: String, width: Int, height: Int) {
            val root = JSONObject()
            root.put("preview", previewDataUrl)
            root.put("width", width)
            root.put("height", height)
            notifyJs(context, webView, "onOcrImageReady", JSONObject.quote(root.toString()))
        }

        private fun notifyResult(json: String) {
            notifyJs(context, webView, "onOcrResult", JSONObject.quote(json))
        }

        private fun notifyError(code: Int, detail: String? = null) {
            val arg = if (detail == null) "" else ", " + JSONObject.quote(detail)
            notifyJs(context, webView, "onOcrError", code.toString() + arg)
        }
    }
}

/**
 * 各ブリッジから JS へ結果を返すための共通処理。
 * evaluateJavascript は UI スレッドで呼ぶ必要があるため、ここに集約する。
 */
private fun evalJs(context: Context, webView: WebView, js: String) {
    (context as? Activity)?.runOnUiThread {
        webView.evaluateJavascript(js, null)
    }
}

/**
 * JS 側のコールバック window.<name>(<argsJs>) を呼ぶ共通処理。
 * JS 側に定義が無い環境でもエラーにならないよう、存在確認つきで呼ぶ。
 * argsJs は JS の式としてそのまま埋め込む（文字列は JSONObject.quote 済みで渡す）。
 */
private fun notifyJs(context: Context, webView: WebView, name: String, argsJs: String) {
    evalJs(context, webView, "window.$name && window.$name($argsJs)")
}

/**
 * ドキュメントUIでファイルを1つ選ばせる共通処理（バックアップ・背景写真・
 * メンバー表OCRで共用）。結果は onActivityResult で受け取る。
 * 選択画面を開けなかった場合は onError を呼ぶ。
 */
private fun pickDocument(
    activity: Activity,
    type: String,
    requestCode: Int,
    onError: () -> Unit
) {
    activity.runOnUiThread {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            this.type = type
        }
        try {
            activity.startActivityForResult(intent, requestCode)
        } catch (e: Exception) {
            onError()
        }
    }
}

/**
 * 画像を「長い辺が maxSide 以下」になるよう、デコード時にサンプリングして
 * 読み込む共通処理（背景写真・メンバー表 OCR で共用）。
 * フル解像度のままデコードすると、大きなカメラ写真（数千万画素）では
 * OutOfMemoryError でアプリが落ちてしまうため、画像の読み込みは必ず
 * この経路を通す。EXIF の向きも反映する。失敗時は null を返し、
 * 例外（Error を含む）は外へ出さない。
 */
private fun decodeImageDownscaled(
    resolver: ContentResolver,
    uri: Uri,
    maxSide: Int
): Bitmap? {
    return try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        val longest = maxOf(bounds.outWidth, bounds.outHeight)
        while (longest / sample > maxSide) sample *= 2
        val opts = BitmapFactory.Options().apply { inSampleSize = sample }
        val decoded = resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, opts)
        } ?: return null
        applyExifOrientation(resolver, uri, decoded)
    } catch (t: Throwable) {
        // OutOfMemoryError などの Error も含めて握りつぶし、呼び出し側で
        // エラーメッセージ表示に落とす（アプリを落とさない）
        null
    }
}

/** EXIF の回転情報を Bitmap に反映する（回転が不要／失敗したときは元のまま） */
private fun applyExifOrientation(
    resolver: ContentResolver,
    uri: Uri,
    bitmap: Bitmap
): Bitmap {
    return try {
        var result = bitmap
        resolver.openInputStream(uri)?.use { input ->
            val exif = ExifInterface(input)
            val orientation = exif.getAttributeInt(
                ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL
            )
            val degrees = when (orientation) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
            if (degrees != 0f) {
                val matrix = Matrix().apply { postRotate(degrees) }
                val rotated = Bitmap.createBitmap(
                    bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true
                )
                if (rotated !== bitmap) result = rotated
            }
        }
        result
    } catch (t: Throwable) {
        bitmap
    }
}
