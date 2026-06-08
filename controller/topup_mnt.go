package controller

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting"
	"github.com/gin-gonic/gin"
	"github.com/thanhpk/randstr"
)

// mntAllowedAmounts lists the only valid MNT top-up amounts.
var mntAllowedAmounts = map[int64]bool{
	10000:  true,
	50000:  true,
	100000: true,
	500000: true,
}

// MntProvider abstracts the MNT payment gateway so the mock can be swapped for a real impl.
type MntProvider interface {
	CreateOrder(tradeNo string, amountMnt int64, notifyUrl, returnUrl string) (payUrl string, qrCode string, err error)
	VerifyCallback(params url.Values) bool
}

// newMntProvider returns the active provider. Replace MockMntProvider with a real impl here
// once the gateway API docs are available.
func newMntProvider() MntProvider {
	return &MockMntProvider{}
}

// MockMntProvider is a development-mode provider. It builds a fake pay URL and accepts
// callbacks whose HMAC-SHA256 signature matches MntSecretKey (or any callback when key is empty).
type MockMntProvider struct{}

func (m *MockMntProvider) CreateOrder(tradeNo string, amountMnt int64, notifyUrl, returnUrl string) (string, string, error) {
	base := setting.MntGatewayUrl
	if base == "" {
		base = "https://mock-mnt-gateway.example.com/pay"
	}
	payUrl := fmt.Sprintf("%s?order=%s&amount=%d", base, tradeNo, amountMnt)
	return payUrl, "", nil
}

func (m *MockMntProvider) VerifyCallback(params url.Values) bool {
	if setting.MntSecretKey == "" {
		// Only accept unsigned callbacks in GIN_MODE=debug (development).
		// Production with an empty key is blocked at startup by InitMntFromEnv,
		// but this guard is a second layer in case of runtime misconfiguration.
		if os.Getenv("GIN_MODE") == "debug" {
			return true
		}
		logger.LogWarn(context.Background(), "MNT webhook rejected: MNT_PAY_SECRET_KEY not configured in production mode")
		return false
	}
	sign := params.Get("sign")
	if sign == "" {
		return false
	}
	return sign == mntComputeSign(params, setting.MntSecretKey)
}

// mntComputeSign builds HMAC-SHA256 over sorted key=value pairs (excluding "sign").
func mntComputeSign(params url.Values, secret string) string {
	keys := make([]string, 0, len(params))
	for k := range params {
		if k != "sign" {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)

	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, k+"="+params.Get(k))
	}
	msg := strings.Join(parts, "&")

	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(msg))
	return hex.EncodeToString(mac.Sum(nil))
}

// mntTradeNo generates a unique order number: MNT + YYYYMMDD + 9 random hex chars.
func mntTradeNo() string {
	date := time.Now().Format("20060102")
	return "MNT" + date + randstr.Hex(9)
}

// ---- Request / Response DTOs ----

type mntPayRequest struct {
	AmountMnt int64 `json:"amount_mnt" binding:"required"`
}

// ---- Handlers ----

// RequestMntPay creates an MNT payment order and returns the pay URL.
// POST /api/user/mnt/pay  (auth required)
func RequestMntPay(c *gin.Context) {
	if !setting.MntPayEnabled {
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "MNT payment is not enabled"})
		return
	}

	var req mntPayRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "invalid request"})
		return
	}

	if !mntAllowedAmounts[req.AmountMnt] {
		logger.LogWarn(c.Request.Context(), fmt.Sprintf("MNT create order rejected: invalid amount %d user_id=%d", req.AmountMnt, c.GetInt("id")))
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "invalid amount; allowed: 10000, 50000, 100000, 500000"})
		return
	}

	userId := c.GetInt("id")
	amountUsd := float64(req.AmountMnt) / setting.MntUsdRate
	tradeNo := mntTradeNo()

	topUp := &model.TopUp{
		UserId:          userId,
		Amount:          req.AmountMnt,
		Money:           amountUsd,
		TradeNo:         tradeNo,
		PaymentMethod:   model.PaymentMethodMnt,
		PaymentProvider: model.PaymentProviderMnt,
		CreateTime:      common.GetTimestamp(),
		Status:          common.TopUpStatusPending,
	}
	if err := topUp.Insert(); err != nil {
		common.SysError(fmt.Sprintf("MNT insert order failed user_id=%d trade_no=%s: %v", userId, tradeNo, err))
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "failed to create order"})
		return
	}

	logger.LogInfo(c.Request.Context(), fmt.Sprintf("MNT order created trade_no=%s amount_mnt=%d amount_usd=%.4f user_id=%d", tradeNo, req.AmountMnt, amountUsd, userId))

	provider := newMntProvider()
	logger.LogInfo(c.Request.Context(), fmt.Sprintf("MNT calling provider CreateOrder trade_no=%s", tradeNo))

	payUrl, qrCode, err := provider.CreateOrder(tradeNo, req.AmountMnt, setting.MntNotifyUrl, setting.MntReturnUrl)
	if err != nil {
		common.SysError(fmt.Sprintf("MNT provider CreateOrder failed trade_no=%s: %v", tradeNo, err))
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "payment gateway error"})
		return
	}

	logger.LogInfo(c.Request.Context(), fmt.Sprintf("MNT provider returned pay_url for trade_no=%s", tradeNo))

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data": gin.H{
			"order_no":   tradeNo,
			"amount_mnt": req.AmountMnt,
			"amount_usd": amountUsd,
			"pay_url":    payUrl,
			"qr_code":    qrCode,
		},
	})
}

// MntWebhook receives the payment gateway callback, verifies signature, and credits quota.
// POST /api/mnt/webhook  (no auth)
func MntWebhook(c *gin.Context) {
	ctx := c.Request.Context()

	bodyBytes, err := io.ReadAll(c.Request.Body)
	if err != nil {
		logger.LogError(ctx, fmt.Sprintf("MNT webhook read body failed client_ip=%s: %v", c.ClientIP(), err))
		c.String(http.StatusBadRequest, "read error")
		return
	}
	rawBody := string(bodyBytes)

	// Parse form params from body (standard form-encoded callback).
	params, err := url.ParseQuery(rawBody)
	if err != nil {
		logger.LogError(ctx, fmt.Sprintf("MNT webhook parse params failed client_ip=%s body_len=%d: %v", c.ClientIP(), len(rawBody), err))
		c.String(http.StatusBadRequest, "parse error")
		return
	}

	// Also accept JSON-style by merging query string params.
	for k, vs := range c.Request.URL.Query() {
		if _, exists := params[k]; !exists {
			params[k] = vs
		}
	}

	tradeNo := params.Get("order_no")
	logger.LogInfo(ctx, fmt.Sprintf("MNT webhook received trade_no=%s client_ip=%s body_len=%d", tradeNo, c.ClientIP(), len(rawBody)))

	provider := newMntProvider()
	if !provider.VerifyCallback(params) {
		logger.LogWarn(ctx, fmt.Sprintf("MNT webhook signature check failed trade_no=%s client_ip=%s", tradeNo, c.ClientIP()))
		c.String(http.StatusBadRequest, "invalid signature")
		return
	}

	if tradeNo == "" {
		logger.LogWarn(ctx, fmt.Sprintf("MNT webhook missing order_no client_ip=%s", c.ClientIP()))
		c.String(http.StatusBadRequest, "missing order_no")
		return
	}

	if err := model.RechargeMnt(tradeNo, rawBody, c.ClientIP()); err != nil {
		logger.LogError(ctx, fmt.Sprintf("MNT recharge failed trade_no=%s client_ip=%s: %v", tradeNo, c.ClientIP(), err))
		c.String(http.StatusInternalServerError, "recharge failed")
		return
	}

	logger.LogInfo(ctx, fmt.Sprintf("MNT webhook processed trade_no=%s client_ip=%s", tradeNo, c.ClientIP()))
	c.String(http.StatusOK, "success")
}

// AdminGetMntOrders returns a paginated list of MNT orders (admin only).
// GET /api/user/topup/mnt?keyword=&user_id=&status=&p=1&page_size=20
func AdminGetMntOrders(c *gin.Context) {
	keyword := c.Query("keyword")
	status := c.Query("status")
	userIdStr := c.Query("user_id")
	var userId int
	if userIdStr != "" {
		if id, err := strconv.Atoi(userIdStr); err == nil {
			userId = id
		}
	}

	pageInfo := common.GetPageQuery(c)

	filter := model.MntTopUpFilter{
		Keyword: keyword,
		UserId:  userId,
		Status:  status,
	}
	topups, total, err := model.GetMntTopUps(filter, pageInfo)
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"success": false, "message": err.Error()})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data":    topups,
		"total":   total,
	})
}

// AdminMarkMntOrderFailed marks a pending MNT order as failed without crediting quota.
// POST /api/user/topup/mnt/fail  (admin only)
func AdminMarkMntOrderFailed(c *gin.Context) {
	var req struct {
		TradeNo string `json:"trade_no" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "missing trade_no"})
		return
	}

	if err := model.MarkMntOrderFailed(req.TradeNo, c.ClientIP()); err != nil {
		logger.LogWarn(c.Request.Context(), fmt.Sprintf("AdminMarkMntOrderFailed failed trade_no=%s admin_id=%d: %v", req.TradeNo, c.GetInt("id"), err))
		c.JSON(http.StatusOK, gin.H{"success": false, "message": err.Error()})
		return
	}

	logger.LogInfo(c.Request.Context(), fmt.Sprintf("AdminMarkMntOrderFailed trade_no=%s admin_id=%d", req.TradeNo, c.GetInt("id")))
	c.JSON(http.StatusOK, gin.H{"success": true})
}

// GetMntOrderStatus returns the current status of an MNT order.
// GET /api/user/mnt/status?order_no=xxx  (auth required)
func GetMntOrderStatus(c *gin.Context) {
	orderNo := c.Query("order_no")
	if orderNo == "" {
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "missing order_no"})
		return
	}

	topUp := model.GetTopUpByTradeNo(orderNo)
	if topUp == nil {
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "order not found"})
		return
	}

	// Ownership check: prevent querying other users' orders.
	userId := c.GetInt("id")
	if topUp.UserId != userId {
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "order not found"})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data": gin.H{
			"order_no":   topUp.TradeNo,
			"status":     topUp.Status,
			"amount_mnt": topUp.Amount,
			"amount_usd": topUp.Money,
		},
	})
}
