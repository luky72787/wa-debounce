// 如果是手机端发出的消息（比如业务员发送的 #ME 或 #AO 指令）
if (req.body.typeWebhook === 'outgoingMessageReceived') {
    // 不做任何防抖等待，直接即时转发给 Make.com！
    await axios.post(MAKE_WEBHOOK_URL, req.body);
    return res.status(200).send('Outgoing command forwarded immediately');
}


const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json());

// ==========================================
// 🎯 核心分流路由表（核对两个场景的 Webhook）
// ==========================================
const MAKE_ROUTING = {
    // 运营1号 (Danilo's 实例 710722733935) -> 对应场景1
    '710722733935': 'https://hook.us2.make.com/wmldwkxq58x3hww3ua8e4xiimueelnit',
    
    // 运营2号 (商业版 实例 710722775501) -> 对应场景2
    '710722775501': 'https://hook.us2.make.com/knhaajl1aaijqh39f5b5xuff93wwptg6'
};

// 兜底地址（默认推给场景1）
const DEFAULT_MAKE_URL = 'https://hook.us2.make.com/wmldwkxq58x3hww3ua8e4xiimueelnit';

function getTargetUrl(idInstance) {
    return MAKE_ROUTING[String(idInstance)] || DEFAULT_MAKE_URL;
}

// 内存单例防抖池
const bufferMap = new Map();

app.post('/webhook', (req, res) => {
    res.status(200).send({ status: 'buffered' });

    const body = req.body;
    const idInstance = String(body?.instanceData?.idInstance || '');
    
    // 🌟 核心修复：无论是谁发的消息（进线或你手机发出），都能完美提取到会话 chatId！
    const chatId = body?.senderData?.chatId || body?.chatData?.chatId || body?.extendedSenderData?.chatId;
    const typeWebhook = body?.typeWebhook || '';

    const text = body?.messageData?.textMessageData?.textMessage 
              || body?.messageData?.extendedTextMessageData?.text
              || body?.messageData?.fileMessageData?.caption 
              || "";

    const imageUrl = body?.messageData?.fileMessageData?.downloadUrl || null;
    const targetMakeUrl = getTargetUrl(idInstance);

    // 如果是自己手机发出的控制指令（如 # 或 ##），或者非图文消息，直接绕过防抖，秒级直推 Make！
    // 这样能确保你的 # 键入指令瞬间生效，不需要等 50 秒防抖窗口！
    if (typeWebhook === 'outgoingMessageReceived' && (text.trim() === '#' || text.trim() === '##')) {
        if (chatId) {
            console.log(`[控制指令放行] 实例: ${idInstance} | 捕获指令: ${text.trim()} -> 立即推送至 Make`);
            axios.post(targetMakeUrl, body).catch(e => console.error(`[${idInstance}] 转发控制指令失败:`, e.message));
        }
        return;
    }

    // 常规非图文消息直接转发
    if (!chatId || (!text.trim() && !imageUrl)) {
        if (chatId) {
            axios.post(targetMakeUrl, body).catch(e => console.error(`[${idInstance}] 转发非图文失败:`, e.message));
        }
        return;
    }

    // 🌟 核心防串线：以 "实例ID_客户手机号" 为唯一键
    const bufferKey = `${idInstance}_${chatId}`;

    if (bufferMap.has(bufferKey)) {
        const item = bufferMap.get(bufferKey);
        clearTimeout(item.timer);
        if (text.trim()) item.texts.push(text.trim());
        if (imageUrl) item.imageUrls.push(imageUrl);
        item.lastBody = body;
    } else {
        bufferMap.set(bufferKey, {
            idInstance: idInstance,
            chatId: chatId,
            texts: text.trim() ? [text.trim()] : [],
            imageUrls: imageUrl ? [imageUrl] : [],
            lastBody: body,
            timer: null
        });
    }

    const currentItem = bufferMap.get(bufferKey);

    // 50 秒防抖窗口（保持原样，老功能绝对不受影响）
    currentItem.timer = setTimeout(async () => {
        const defaultText = currentItem.imageUrls.length > 0 
            ? "Please inspect this engineering drawing or site photo and provide professional recommendations." 
            : "";
        const mergedText = currentItem.texts.join(' ') || defaultText;
        const finalPayload = currentItem.lastBody;

        if (!finalPayload.messageData) {
            finalPayload.messageData = {};
        }

        if (finalPayload.messageData.textMessageData) {
            finalPayload.messageData.textMessageData.textMessage = mergedText;
        } else if (finalPayload.messageData.extendedTextMessageData) {
            finalPayload.messageData.extendedTextMessageData.text = mergedText;
        } else {
            finalPayload.messageData.textMessageData = { textMessage: mergedText };
        }

        if (currentItem.imageUrls.length > 0) {
            const latestImage = currentItem.imageUrls[currentItem.imageUrls.length - 1];
            finalPayload.attachedImageUrl = latestImage;

            if (!finalPayload.messageData.fileMessageData) {
                finalPayload.messageData.fileMessageData = {};
            }
            finalPayload.messageData.fileMessageData.downloadUrl = latestImage;

            finalPayload.difyFiles = [
                {
                    type: "image",
                    transfer_method: "remote_url",
                    url: latestImage
                }
            ];
        } else {
            finalPayload.difyFiles = [];
        }

        const destinationUrl = getTargetUrl(currentItem.idInstance);

        try {
            console.log(`[图文防抖完成] 账号实例: ${currentItem.idInstance} | 客户: ${currentItem.chatId} | 合并: ${currentItem.texts.length} 段字, ${currentItem.imageUrls.length} 张图 -> 推送至: ${destinationUrl}`);
            await axios.post(destinationUrl, finalPayload);
        } catch (err) {
            console.error(`[推送失败] 实例 ${currentItem.idInstance}:`, err.message);
        } finally {
            bufferMap.delete(bufferKey);
        }
    }, 50000);
});

app.get('/', (req, res) => {
    res.send('WhatsApp Unified Multi-Instance Debounce Gateway with Command Bypass is Running Perfectly!');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Unified Gateway live on port ${PORT}`));
