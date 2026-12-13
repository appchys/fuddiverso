// Telegram Bot Integration - Tokens updated 2026-07-24
const axios = require('axios');
const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { processOrderAction } = require('./delivery');

// Obtener tokens de Telegram (primero intenta process.env, luego functions.config())
let STORE_BOT_TOKEN = process.env.STORE_BOT_TOKEN;
let DELIVERY_BOT_TOKEN = process.env.DELIVERY_BOT_TOKEN;
let CUSTOMER_BOT_TOKEN = process.env.CUSTOMER_BOT_TOKEN;
let ADMIN_BOT_TOKEN = process.env.ADMIN_BOT_TOKEN;

// Fallback a functions.config() si no está en process.env
try {
    const config = functions.config();
    if (config.telegram) {
        if (!STORE_BOT_TOKEN) STORE_BOT_TOKEN = config.telegram.store_token;
        if (!DELIVERY_BOT_TOKEN) DELIVERY_BOT_TOKEN = config.telegram.delivery_token;
        if (!CUSTOMER_BOT_TOKEN) CUSTOMER_BOT_TOKEN = config.telegram.customer_token;
        if (!ADMIN_BOT_TOKEN) ADMIN_BOT_TOKEN = config.telegram.admin_token;
    }
} catch (e) {
    console.warn('⚠️ No se pudo acceder a functions.config(), usando process.env');
}

// LOG INICIAL PARA VALIDAR TOKENS
console.log('🔍 [Telegram Init] Validando tokens de Telegram:');
console.log(`✓ STORE_BOT_TOKEN: ${STORE_BOT_TOKEN ? '✅ CONFIGURADO' : '❌ NO CONFIGURADO'}`);
console.log(`✓ DELIVERY_BOT_TOKEN: ${DELIVERY_BOT_TOKEN ? '✅ CONFIGURADO' : '❌ NO CONFIGURADO'}`);
console.log(`✓ CUSTOMER_BOT_TOKEN: ${CUSTOMER_BOT_TOKEN ? '✅ CONFIGURADO' : '❌ NO CONFIGURADO'}`);
console.log(`✓ ADMIN_BOT_TOKEN: ${ADMIN_BOT_TOKEN ? '✅ CONFIGURADO' : '❌ NO CONFIGURADO'}`);

/**
 * Obtener la URL base de la app desde settings o env variables
 */
async function getAppUrl() {
    try {
        const doc = await admin.firestore().collection('settings').doc('general').get();
        if (doc.exists && doc.data().appUrl) {
            return doc.data().appUrl;
        }
    } catch (e) {
        console.warn('⚠️ Error al obtener settings/general para appUrl:', e.message);
    }
    // Fallback variable de entorno o por defecto
    return process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://fuddi.shop';
}

// ─── Template Engine ─────────────────────────────────────────
let _templateCache = null;
let _templateCacheTime = 0;
const TEMPLATE_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

/**
 * Obtener plantillas de Firestore con cache en memoria
 */
async function getTemplatesFromFirestore() {
    const now = Date.now();
    if (_templateCache && (now - _templateCacheTime) < TEMPLATE_CACHE_TTL) {
        return _templateCache;
    }
    try {
        const snapshot = await admin.firestore().collection('telegramTemplates').get();
        const templates = {};
        const buttons = {};
        snapshot.docs.forEach(doc => {
            const data = doc.data();
            const key = `${data.recipient}_${data.event}`;
            templates[key] = data.template || '';
            if (data.buttons) {
                // Reconstruct 2D array from flat structure with row indices
                const buttonRows = {};
                data.buttons.forEach(btn => {
                    if (!buttonRows[btn.row]) buttonRows[btn.row] = [];
                    buttonRows[btn.row].push({
                        text: btn.text,
                        callback_data: btn.value // Telegram necesita callback_data
                    });
                });
                buttons[key] = Object.values(buttonRows);
            }
        });
        _templateCache = { templates, buttons };
        _templateCacheTime = now;
        return _templateCache;
    } catch (error) {
        console.error('Error fetching telegram templates:', error);
        return _templateCache || { templates: {}, buttons: {} };
    }
}

/**
 * Reemplazar {{variables}} en un template string y soportar lógica condicional simple
 * Sintaxis bloque if: {{#if variable == 'valor'}} ... {{/if}}
 * Soporta: ==, !=, y solo variable (existencia)
 */
function renderTemplate(templateString, variables) {
    if (!templateString) return null;
    let result = templateString;

    // 1. Procesar bloques condicionales: {{#if condition}} content [{{else}} alternative] {{/if}}
    // Regex para capturar {{#if (variable)(operator)?('value')?}} (content) [{{else}} (alternative)] {{/if}}
    const ifRegex = /\{\{#if\s+([\w.]+)(?:\s*(==|!=|contains)\s*(?:'([^']*)'|"([^"]*)"))?\s*\}\}([\s\S]*?)(?:\{\{else\}\}([\s\S]*?))?\{\{\/if\}\}/g;

    result = result.replace(ifRegex, (match, variable, operator, val1, val2, content, alternative) => {
        const varValue = variables[variable];
        const compareValue = val1 || val2;
        let show = false;

        if (operator === '==') {
            show = String(varValue) === String(compareValue);
        } else if (operator === '!=') {
            show = String(varValue) !== String(compareValue);
        } else if (operator === 'contains') {
            show = String(varValue).toLowerCase().includes(String(compareValue).toLowerCase());
        } else {
            // Solo {{#if variable}} -> chequear si existe y es truthy
            show = !!varValue;
        }

        if (show) return content;
        return alternative || '';
    });

    // 2. Reemplazar variables normales: {{variable}}
    for (const [key, value] of Object.entries(variables)) {
        const regex = new RegExp(`\\{\\{${key}\\}\\}`, 'g');
        result = result.replace(regex, value != null ? String(value) : '');
    }

    // 3. Limpieza de tags <a> vacíos o rotos que causan crasheos de parseo en Telegram
    // Si queda un <a href="">Texto</a>, remueve la a y su cierre, dejando "Texto"
    result = result.replace(/<a\s+href=["']\s*["'][^>]*>(.*?)<\/a>/gi, '$1');

    return result;
}

/**
 * Convierte cualquier representación de scheduledDate (Timestamp, {seconds}, Date o string YYYY-MM-DD)
 * a un objeto Date válido, interpretando cadenas 'YYYY-MM-DD' en la zona horaria de Ecuador (UTC-5).
 */
function parseOrderScheduledDate(sd, scheduledTime = '') {
    if (!sd) return null;

    if (typeof sd === 'string') {
        const dateOnlyMatch = sd.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (dateOnlyMatch) {
            const year = parseInt(dateOnlyMatch[1], 10);
            const month = parseInt(dateOnlyMatch[2], 10);
            const day = parseInt(dateOnlyMatch[3], 10);
            let hours = 12;
            let minutes = 0;
            if (scheduledTime && scheduledTime.includes(':')) {
                const parts = scheduledTime.split(':').map(Number);
                if (!isNaN(parts[0])) hours = parts[0];
                if (!isNaN(parts[1])) minutes = parts[1];
            }
            // Ecuador (America/Guayaquil) es UTC-5 fijo todo el año
            return new Date(Date.UTC(year, month - 1, day, hours + 5, minutes, 0, 0));
        }
        const parsed = new Date(sd);
        return isNaN(parsed.getTime()) ? null : parsed;
    }

    if (sd.toDate && typeof sd.toDate === 'function') {
        const d = sd.toDate();
        return isNaN(d.getTime()) ? null : d;
    }
    if (sd.seconds !== undefined) {
        const d = new Date(sd.seconds * 1000);
        return isNaN(d.getTime()) ? null : d;
    }
    if (sd._seconds !== undefined) {
        const d = new Date(sd._seconds * 1000);
        return isNaN(d.getTime()) ? null : d;
    }
    if (sd instanceof Date) {
        return isNaN(sd.getTime()) ? null : sd;
    }

    const fallback = new Date(sd);
    return isNaN(fallback.getTime()) ? null : fallback;
}

/**
 * Formatea el texto de programación para mensajes y enlaces de WhatsApp usando siempre America/Guayaquil.
 */
function formatWhatsAppScheduledOrderType(timing, multilineDate = false) {
    if (timing?.type !== 'scheduled') {
        return '⚡ Inmediato';
    }

    const scheduledTime = timing.scheduledTime || '';
    const dateObj = parseOrderScheduledDate(timing.scheduledDate, scheduledTime);
    if (!dateObj) {
        return `⏰ Programado para las ${scheduledTime}`;
    }

    const timeZone = 'America/Guayaquil';
    const now = new Date();
    const isoDateFormatter = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    });

    const todayStr = isoDateFormatter.format(now);
    const tomorrowStr = isoDateFormatter.format(new Date(now.getTime() + 24 * 60 * 60 * 1000));
    const scheduledStr = isoDateFormatter.format(dateObj);

    if (scheduledStr === todayStr) {
        return `⏰ Programado para hoy a las ${scheduledTime}`;
    }
    if (scheduledStr === tomorrowStr) {
        return `⏰ Programado para mañana a las ${scheduledTime}`;
    }

    const [, monthNum, dayNum] = scheduledStr.split('-').map(Number);
    const months = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    const sep = multilineDate ? '\n' : ' ';
    return `⏰ Programado para:${sep}${dayNum} de ${months[(monthNum || 1) - 1]} a las ${scheduledTime}`;
}

/**
 * Helper para obtener fechas formateadas
 */
function getFormattedScheduledTime(orderData) {
    let scheduledTimeStr = 'Inmediato';
    let scheduledDateTimeStr = 'Inmediato';
    let timingType = 'Inmediato';

    if (orderData.timing?.type === 'scheduled') {
        const scheduledTime = orderData.timing.scheduledTime || '';
        timingType = 'Programado';
        scheduledTimeStr = scheduledTime;
        scheduledDateTimeStr = scheduledTime;

        const dateObj = parseOrderScheduledDate(orderData.timing.scheduledDate, scheduledTime);

        if (dateObj) {
            // Configuración para Zona Horaria de Ecuador
            const timeZone = 'America/Guayaquil';
            const now = new Date();

            // Formateadores
            const isoDateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });

            const todayStr = isoDateFormatter.format(now);
            const scheduledStr = isoDateFormatter.format(dateObj);
            const tomorrowStr = isoDateFormatter.format(new Date(now.getTime() + 24 * 60 * 60 * 1000));

            if (scheduledStr === todayStr) {
                scheduledDateTimeStr = `Hoy a las ${scheduledTime}`;
            } else if (scheduledStr === tomorrowStr) {
                scheduledDateTimeStr = `Mañana a las ${scheduledTime}`;
            } else {
                // Formato: "Sábado 21 de febrero"
                const fullDateFormatter = new Intl.DateTimeFormat('es-EC', {
                    timeZone,
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long'
                });

                let datePart = fullDateFormatter.format(dateObj);
                // Capitalizar primera letra
                datePart = datePart.charAt(0).toUpperCase() + datePart.slice(1);

                scheduledDateTimeStr = `${datePart} a las ${scheduledTime}`;
            }
        }
    }

    return { scheduledTimeStr, scheduledDateTimeStr, timingType };
}

/**
 * Helper para calcular dinámicamente el tiempo de recogida para el delivery
 */
function getDynamicPickupTimeInfo(orderData, businessData = null) {
    const prepMinutes = Number(
        orderData.preparationTime ??
        businessData?.deliveryTime ??
        businessData?.defaultDeliveryTime ??
        30
    );

    let targetDate = null;

    if (orderData.timing?.type === 'scheduled') {
        const time = orderData.timing.scheduledTime || '';
        const dateObj = parseOrderScheduledDate(orderData.timing.scheduledDate, time);

        if (dateObj && time && time.includes(':')) {
            const [hours, minutes] = time.split(':').map(Number);
            const ecDateStr = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'America/Guayaquil',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).format(dateObj);
            const [year, month, day] = ecDateStr.split('-').map(Number);
            // Ecuador es UTC-5 fijo todo el año
            const deliveryUtcMs = Date.UTC(year, (month || 1) - 1, day || 1, (hours || 0) + 5, minutes || 0, 0, 0);
            // Para delivery programado, la comida debe estar lista para recoger ~22 min antes de la hora de entrega
            targetDate = new Date(deliveryUtcMs - 22 * 60 * 1000);
        }
    }

    if (!targetDate) {
        // Inmediato
        let baseDate = null;
        if (orderData.createdAt) {
            const cd = orderData.createdAt;
            if (cd.toDate && typeof cd.toDate === 'function') baseDate = cd.toDate();
            else if (cd.seconds !== undefined) baseDate = new Date(cd.seconds * 1000);
            else if (cd._seconds !== undefined) baseDate = new Date(cd._seconds * 1000);
            else if (cd instanceof Date) baseDate = cd;
            else baseDate = new Date(cd);
        }
        if (!baseDate || isNaN(baseDate.getTime())) {
            baseDate = new Date();
        }

        targetDate = new Date(baseDate.getTime() + prepMinutes * 60 * 1000);

        // Si se actualizó después de la creación y targetDate inicial ya expiró
        let updatedDate = null;
        if (orderData.updatedAt) {
            const ud = orderData.updatedAt;
            if (ud.toDate && typeof ud.toDate === 'function') updatedDate = ud.toDate();
            else if (ud.seconds !== undefined) updatedDate = new Date(ud.seconds * 1000);
            else if (ud._seconds !== undefined) updatedDate = new Date(ud._seconds * 1000);
            else if (ud instanceof Date) updatedDate = ud;
            else updatedDate = new Date(ud);
        }

        const nowMs = Date.now();
        if (targetDate.getTime() < nowMs && updatedDate && !isNaN(updatedDate.getTime()) && (updatedDate.getTime() + prepMinutes * 60 * 1000 > nowMs)) {
            targetDate = new Date(updatedDate.getTime() + prepMinutes * 60 * 1000);
        }
    }

    const now = new Date();
    const diffMs = targetDate.getTime() - now.getTime();
    const diffMinutes = Math.max(0, Math.round(diffMs / 60000));

    // Formatear hora de Ecuador (HH:MM)
    const timeZone = 'America/Guayaquil';
    const timeFormatter = new Intl.DateTimeFormat('es-EC', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });
    const timeStr = timeFormatter.format(targetDate);

    const pickupTimeWhatsApp = `Recoger en *${diffMinutes} minuto${diffMinutes === 1 ? '' : 's'}* (${timeStr})`;
    const pickupTimeTelegram = `Recoger en <b>${diffMinutes} minuto${diffMinutes === 1 ? '' : 's'}</b> (${timeStr})`;

    return {
        diffMinutes,
        timeStr,
        pickupTimeWhatsApp,
        pickupTimeTelegram
    };
}

/**
 * Obtener el nombre real de la tienda (negocio) desde orderData o Firestore
 */
async function resolveBusinessName(orderData, defaultName = 'Tienda') {
    if (!orderData) return defaultName;
    if (orderData.businessName && typeof orderData.businessName === 'string' && orderData.businessName.trim().length > 0 && orderData.businessName !== 'Tienda' && orderData.businessName !== 'Negocio') {
        return orderData.businessName;
    }
    if (orderData.businessId) {
        try {
            const businessDoc = await admin.firestore().collection('businesses').doc(orderData.businessId).get();
            if (businessDoc.exists && businessDoc.data()?.name) {
                return businessDoc.data().name;
            }
        } catch (e) {
            console.error('Error al resolver el nombre de la tienda:', e);
        }
    }
    if (orderData.businessName && typeof orderData.businessName === 'string' && orderData.businessName.trim().length > 0) {
        return orderData.businessName;
    }
    return defaultName;
}

/**
 * Obtener el texto formateado del método de pago con icono
 */
function getPaymentMethodText(orderData) {
    const paymentMethod = (orderData?.payment?.method || '').toLowerCase();
    if (paymentMethod === 'cash' || paymentMethod === 'efectivo') return '💵 Efectivo';
    if (paymentMethod === 'transfer' || paymentMethod === 'transferencia') return '🏦 Transferencia';
    if (paymentMethod === 'mixed' || paymentMethod === 'mixto') return '💳 Mixto';
    if (paymentMethod === 'card' || paymentMethod === 'tarjeta') return '💳 Tarjeta';
    return orderData?.payment?.method ? `💳 ${orderData.payment.method}` : '💳 No especificado';
}


/**
 * Calcular subtotal, envío, créditos aplicados y total efectivo a cobrar de una orden
 */
function getOrderFinancials(orderData) {
    const itemsSubtotal = Array.isArray(orderData?.items)
        ? orderData.items.reduce((sum, item) => {
            const price = item.price ?? item.product?.price ?? 0;
            return sum + (price * (item.quantity || 1));
        }, 0)
        : 0;
    const rawTotal = Number(orderData?.total ?? orderData?.payment?.total ?? 0);
    const creditUsed = Number(orderData?.creditUsed ?? orderData?.payment?.creditsAmount ?? 0);
    const subtotal = (typeof orderData?.subtotal === 'number' && orderData.subtotal > 0)
        ? orderData.subtotal
        : (itemsSubtotal > 0
            ? itemsSubtotal
            : Math.max(0, rawTotal - (orderData?.delivery?.type === 'delivery' ? Number(orderData?.delivery?.deliveryCost ?? 0) : 0)));
    const deliveryCost = orderData?.delivery?.type === 'pickup'
        ? 0
        : (orderData?.delivery?.deliveryCost !== undefined
            ? Number(orderData.delivery.deliveryCost)
            : (orderData?.delivery?.cost !== undefined
                ? Number(orderData.delivery.cost)
                : Math.max(0, rawTotal + creditUsed - subtotal)));
    const grossTotal = subtotal + deliveryCost;
    const effectiveTotal = Math.max(
        0,
        creditUsed > 0 && Math.abs(rawTotal - grossTotal) < 0.02
            ? rawTotal - creditUsed
            : rawTotal
    );
    return { subtotal, deliveryCost, creditUsed, grossTotal, effectiveTotal };
}

/**
 * Construir mapa de variables a partir de una orden
 */
function buildTemplateVariables(orderData, businessName, options = {}, businessData = null) {
    const orderId = orderData.id || '';
    const customerName = orderData.customer?.name || 'No especificado';
    const phone = orderData.customer?.phone || '';
    const { subtotal, deliveryCost, creditUsed, effectiveTotal: total } = getOrderFinancials(orderData);
    const paymentMethod = orderData.payment?.method || 'No especificado';
    let paymentMethodText = '';
    if (paymentMethod === 'cash') paymentMethodText = '💵 Efectivo';
    else if (paymentMethod === 'transfer') paymentMethodText = '🏦 Transferencia';
    else if (paymentMethod === 'mixed') paymentMethodText = '💳 Mixto';

    const deliveryAddress = orderData.delivery?.type === 'pickup'
        ? '🏪 Retiro en tienda'
        : (orderData.delivery?.references || 'Dirección no especificada');

    let deliveryTypeText = 'A Domicilio';
    if (orderData.delivery?.type === 'pickup') {
        deliveryTypeText = 'Retiro en tienda';
    } else if (orderData.delivery?.type) {
        deliveryTypeText = orderData.delivery.type === 'delivery' ? 'A Domicilio' : orderData.delivery.type;
    }

    const deliveryTypeRaw = orderData.delivery?.type || 'delivery';

    // Timing
    const { scheduledTimeStr, scheduledDateTimeStr } = getFormattedScheduledTime(orderData);

    // Maps link
    let mapsLink = '';
    if (orderData.delivery?.latlong) {
        const [lat, lng] = orderData.delivery.latlong.split(',').map(s => s.trim());
        if (lat && lng) {
            mapsLink = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
        }
    }

    // Items text
    let itemsText = '';
    if (Array.isArray(orderData.items) && orderData.items.length > 0) {
        const groupedItems = {};
        orderData.items.forEach(item => {
            const productName = item.name || 'Producto';
            if (!groupedItems[productName]) groupedItems[productName] = [];
            groupedItems[productName].push(item);
        });
        Object.keys(groupedItems).forEach(productName => {
            const items = groupedItems[productName];
            const hasVariants = items.some(item => item.variant && item.variant.trim() !== '');
            if (hasVariants) {
                itemsText += `${productName}\n`;
                items.forEach(item => {
                    itemsText += `( ${item.quantity || 1} ) ${item.variant || productName}\n`;
                });
            } else {
                items.forEach(item => {
                    itemsText += `( ${item.quantity || 1} ) ${productName}\n`;
                });
            }
        });
    }

    // WhatsApp link
    let whatsappLink = '';
    let whatsappLinkHtml = '';
    if (phone && phone.trim().length > 0) {
        const formattedPhone = phone.replace(/^0/, '').trim();
        if (formattedPhone.length > 0) {
            whatsappLink = `https://wa.me/593${formattedPhone}`;
            const waMessage = encodeURIComponent(`Hola, soy delivery de ${businessName}.`);
            whatsappLinkHtml = `<a href="${whatsappLink}?text=${waMessage}">${phone}</a>`;
        }
    }

    // Maps link HTML
    let mapsLinkHtml = '';
    if (mapsLink && mapsLink.trim().length > 0) {
        mapsLinkHtml = `<a href="${mapsLink}">Ver en Google Maps</a>`;
    }

    // Location image HTML
    let locationImageLinkHtml = '';
    const locationImageLink = orderData.delivery?.photo || orderData.delivery?.image || '';
    if (locationImageLink && typeof locationImageLink === 'string' && locationImageLink.trim().length > 0) {
        locationImageLinkHtml = `<a href="${locationImageLink}">Ver foto de ubicación</a>`;
    }

    const commissionAmount = typeof orderData.totalCommission === 'number'
        ? orderData.totalCommission
        : (typeof orderData.commissionTotal === 'number'
            ? orderData.commissionTotal
            : (Array.isArray(orderData.items)
                ? orderData.items.reduce((sum, item) => sum + ((item.commission || 0) * (item.quantity || 1)), 0)
                : 0));

    const storeSubtotal = orderData.items?.reduce((sum, item) => {
        const itemStore = item.storeReceives !== undefined
            ? item.storeReceives
            : (item.basePrice !== undefined ? item.basePrice : ((item.price || 0) - (item.commission || 0)));
        return sum + (itemStore * (item.quantity || 1));
    }, 0) || Math.max(0, subtotal - commissionAmount);

    const pickupTimeInfo = getDynamicPickupTimeInfo(orderData, businessData);

    return {
        businessName: businessName || 'Negocio',
        customerName,
        customerPhone: phone,
        customerPhoneFormatted: phone,
        orderId: orderId.slice(0, 6),
        total: `$${total.toFixed(2)}`,
        subtotal: `$${storeSubtotal.toFixed(2)}`,
        publicSubtotal: `$${subtotal.toFixed(2)}`,
        storeSubtotal: `$${storeSubtotal.toFixed(2)}`,
        commission: `$${commissionAmount.toFixed(2)}`,
        commissionVal: commissionAmount.toFixed(2),
        deliveryCost: `$${deliveryCost.toFixed(2)}`,
        creditUsed: creditUsed > 0 ? `$${creditUsed.toFixed(2)}` : '',
        creditsLine: creditUsed > 0 ? `🎁 Crédito aplicado: -$${creditUsed.toFixed(2)}` : '',
        paymentMethod: paymentMethodText,
        deliveryAddress,
        deliveryType: deliveryTypeText,
        deliveryTypeRaw: deliveryTypeRaw,
        scheduledTime: scheduledTimeStr,
        scheduledDateTime: scheduledDateTimeStr,
        pickupTimeLine: pickupTimeInfo.pickupTimeTelegram,
        pickupTime: pickupTimeInfo.pickupTimeTelegram,
        pickupTimeFormatted: pickupTimeInfo.pickupTimeTelegram,
        pickupMinutes: pickupTimeInfo.diffMinutes,
        pickupTimeStr: pickupTimeInfo.timeStr,
        items: itemsText.trim(),
        // URLs (para templates que quieran envolver manualmente)
        mapsLink: mapsLink,
        whatsappLink: whatsappLink,
        locationImageLink: locationImageLink,
        // HTML formado (para templates que usen directo)
        mapsLinkHtml: mapsLinkHtml,
        whatsappLinkHtml: whatsappLinkHtml,
        locationImageLinkHtml: locationImageLinkHtml,
        deliveryName: options.deliveryName || '',
        locationPhoto: orderData.delivery?.photo || '',
        orderStatus: orderData.status || 'pending',
        orderStatusLabel: ({
            pending: 'Pendiente',
            confirmed: 'Confirmado',
            preparing: 'Preparando',
            ready: 'Listo',
            on_way: 'En camino',
            delivered: 'Entregado',
            cancelled: 'Cancelado',
            borrador: 'Borrador'
        })[orderData.status || 'pending'] || (orderData.status || 'Pendiente'),
        paymentMethodRaw: paymentMethod,
        cashAmount: orderData.payment?.cashAmount !== undefined ? `$${orderData.payment.cashAmount.toFixed(2)}` : '',
        transferAmount: orderData.payment?.transferAmount !== undefined ? `$${orderData.payment.transferAmount.toFixed(2)}` : '',
        valorACobrar: paymentMethod === 'cash' ? `$${total.toFixed(2)}` : (paymentMethod === 'mixed' ? `$${(orderData.payment?.cashAmount || 0).toFixed(2)}` : ''),
        // Timing: 'immediate' | 'scheduled'
        orderTimingType: orderData.timing?.type || 'immediate',
        // Delivery acceptance status: 'accepted' | 'pending'
        deliveryAcceptanceStatus: options.deliveryAcceptanceStatus || '',
    };
}

/**
 * Función para formatear el mensaje de Telegram
 * Intenta usar plantilla de Firestore primero, luego fallback a hardcoded.
 */
async function formatTelegramMessage(orderData, businessName, isAcceptedOrKey = false, businessData = null) {
    let templateKey = '';
    let isAccepted = false;
    let isAdminNewOrder = false;

    if (typeof isAcceptedOrKey === 'string') {
        templateKey = isAcceptedOrKey;
        isAdminNewOrder = templateKey === 'admin_new_order' || templateKey === 'admin_to_store';
        // Para el fallback recordamos el comportamiento anterior:
        // delivery_assigned usaba false, store_new_order usaba true.
        // Otros estados (como accepted, on_way) suelen querer el detalle completo.
        isAccepted = templateKey !== 'delivery_assigned';
    } else {
        isAccepted = isAcceptedOrKey;
        templateKey = isAccepted ? 'store_new_order' : 'delivery_assigned';
    }

    // ─── Try template from Firestore ───
    try {
        const templateData = await getTemplatesFromFirestore();
        let template = templateData.templates[templateKey];
        const buttons = templateData.buttons[templateKey];

        if (templateKey === 'delivery_assigned') {
            // Si la plantilla en Firestore no tiene whatsapp, o detalles de pago o hora (es la versión antigua corta),
            // usar la plantilla completa de delivery_accepted (adaptando el encabezado si aplica) o el fallback
            const hasPhone = template && (template.includes('whatsapp') || template.includes('customerPhone') || template.includes('Whatsapp'));
            const hasPayment = template && (template.includes('pago') || template.includes('Pago') || template.includes('subtotal'));
            const hasTime = template && (template.includes('scheduled') || template.includes('Hora'));
            if (!template || !hasPhone || !hasPayment || !hasTime) {
                if (templateData.templates['delivery_accepted']) {
                    template = templateData.templates['delivery_accepted']
                        .replace('{{businessName}}!', '[{{businessName}}] tiene un pedido para ti!')
                        .replace('<b>{{businessName}}!</b>', '<b>[{{businessName}}]</b> tiene un pedido para ti!');
                } else {
                    template = null;
                }
            }
        }
        
        if (template && (templateKey === 'delivery_assigned' || templateKey === 'delivery_accepted') && !template.includes('pickupTimeLine')) {
            template = template.replace(/(\{\{scheduledDateTime\}\})/g, '$1\n{{pickupTimeLine}}');
        }

        if (template) {
            const variables = buildTemplateVariables(orderData, businessName, {}, businessData);
            if (variables.creditsLine && !template.includes('creditsLine') && !template.includes('creditUsed')) {
                if (template.includes('{{deliveryCost}}')) {
                    template = template.replace(/(\{\{deliveryCost\}\})/g, '$1\n{{creditsLine}}');
                } else if (template.includes('{{paymentMethod}}')) {
                    template = template.replace(/(\{\{paymentMethod\}\})/g, '{{creditsLine}}\n$1');
                }
            }
            const rendered = renderTemplate(template, variables);
            if (rendered) {
                let mapsLink = '';
                let locationImageLink = '';
                if (orderData.delivery?.latlong) {
                    const [lat, lng] = orderData.delivery.latlong.split(',').map(s => s.trim());
                    if (lat && lng) {
                        mapsLink = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
                        locationImageLink = `https://maps.googleapis.com/maps/api/staticmap?center=${lat},${lng}&zoom=15&size=400x200&markers=color:red%7C${lat},${lng}&key=`;
                    }
                }
                
                // Build replyMarkup if buttons exist
                let replyMarkup = null;
                if (buttons && buttons.length > 0) {
                    replyMarkup = { inline_keyboard: buttons };
                }
                
                return { text: rendered, mapsLink, locationImageLink, replyMarkup };
            }
        }
    } catch (err) {
        console.log('Template lookup failed, using hardcoded:', err.message);
    }

    // ─── Fallback: hardcoded message ───
    const orderId = orderData.id || '';

    // Información de entrega
    const { scheduledDateTimeStr, timingType } = getFormattedScheduledTime(orderData);
    let scheduledTimeStr = scheduledDateTimeStr;

    let deliveryInfo = orderData.delivery?.references || 'Dirección no especificada';
    if (orderData.delivery?.type === 'pickup') {
        deliveryInfo = '🏪 Retiro en tienda';
    }
    let mapsLink = '';
    if (orderData.delivery?.latlong) {
        const [lat, lng] = orderData.delivery.latlong.split(',').map(s => s.trim());
        if (lat && lng && lat.length > 0 && lng.length > 0) {
            mapsLink = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
        }
    }
    let locationImageLink = orderData.delivery?.photo || orderData.delivery?.image || '';
    // Asegurar que locationImageLink sea una URL válida
    if (locationImageLink && typeof locationImageLink === 'string' && locationImageLink.trim().length === 0) {
        locationImageLink = '';
    }

    // Información de pago
    const paymentMethod = orderData.payment?.method || 'No especificado';
    let paymentMethodText = '';
    if (paymentMethod === 'cash') paymentMethodText = '💵 Efectivo';
    else if (paymentMethod === 'transfer') paymentMethodText = '🏦 Transferencia';
    else if (paymentMethod === 'mixed') paymentMethodText = '💳 Mixto';

    const { subtotal, deliveryCost, creditUsed, effectiveTotal: total } = getOrderFinancials(orderData);
    const commissionAmount = typeof orderData.totalCommission === 'number'
        ? orderData.totalCommission
        : (typeof orderData.commissionTotal === 'number'
            ? orderData.commissionTotal
            : (Array.isArray(orderData.items)
                ? orderData.items.reduce((sum, item) => sum + ((item.commission || 0) * (item.quantity || 1)), 0)
                : 0));

    const storeSubtotal = orderData.items?.reduce((sum, item) => {
        const itemStore = item.storeReceives !== undefined
            ? item.storeReceives
            : (item.basePrice !== undefined ? item.basePrice : ((item.price || 0) - (item.commission || 0)));
        return sum + (itemStore * (item.quantity || 1));
    }, 0) || Math.max(0, subtotal - commissionAmount);

    const customerName = orderData.customer?.name || 'No especificado';
    const phone = orderData.customer?.phone || '';

    // Detalles del pedido
    let itemsText = "";
    if (Array.isArray(orderData.items) && orderData.items.length > 0) {
        itemsText += `\n<b>Detalles del pedido</b>\n`;

        // Agrupar por nombre de producto
        const groupedItems = {};

        orderData.items.forEach(item => {
            const productName = item.name || 'Producto';

            if (!groupedItems[productName]) {
                groupedItems[productName] = [];
            }
            groupedItems[productName].push(item);
        });

        // Renderizar items agrupados
        Object.keys(groupedItems).forEach(productName => {
            const items = groupedItems[productName];

            // Si el producto tiene variantes (campo variant no vacío)
            const hasVariants = items.some(item => item.variant && item.variant.trim() !== '');

            if (hasVariants) {
                // Mostrar nombre del producto como título
                itemsText += `${productName}\n`;
                // Mostrar cada variante con su cantidad
                items.forEach(item => {
                    const quantity = item.quantity || 1;
                    const variantName = item.variant || productName;
                    itemsText += `( ${quantity} ) ${variantName}\n`;
                });
            } else {
                // Producto sin variantes: mostrar directamente con cantidad
                items.forEach(item => {
                    const quantity = item.quantity || 1;
                    itemsText += `( ${quantity} ) ${productName}\n`;
                });
            }
        });
    }

    let text = "";

    if (!isAccepted) {
        // FORMATO PARA PEDIDO ASIGNADO
        text += `🛵 <b>[${businessName}]</b> tiene un pedido para ti!\n`;
    } else {
        // FORMATO PARA PEDIDO ACEPTADO
        text += `🛵 <b>${businessName}!</b>\n`;
    }

    const timingIcon = timingType === 'Inmediato' ? '⚡' : '⏰';
    text += `Hora estimada: ${timingIcon} ${scheduledTimeStr}\n`;
    if (orderData.delivery?.type === 'delivery') {
        const pickupInfo = getDynamicPickupTimeInfo(orderData, businessData);
        if (pickupInfo?.pickupTimeTelegram) {
            text += `${pickupInfo.pickupTimeTelegram}\n`;
        }
    }
    text += `\n`;

    text += `<b>Datos del cliente</b>\n`;
    text += `👤 Nombres: ${customerName}\n`;
    if (phone && phone.trim().length > 0) {
        const waMessage = encodeURIComponent(`Hola, soy delivery de ${businessName}.`);
        const formattedPhone = phone.replace(/^0/, '').trim();
        if (formattedPhone.length > 0) {
            const waLink = `https://wa.me/593${formattedPhone}?text=${waMessage}`;
            text += `📱 Whatsapp: <a href="${waLink}">${phone}</a>\n`;
        } else {
            text += `📱 Whatsapp: ${phone}\n`;
        }
    } else {
        text += `📱 Whatsapp: No registrado\n`;
    }

    text += `\n<b>Datos de entrega</b>\n`;
    if (mapsLink && mapsLink.trim().length > 0) {
        text += `🗺️ <a href="${mapsLink}">Ver en Google Maps</a>\n`;
    }
    if (locationImageLink && locationImageLink.trim().length > 0) {
        text += `📸 <a href="${locationImageLink}">Ver foto de ubicación</a>\n`;
    }
    text += `${deliveryInfo}\n`;

    if (itemsText) {
        text += itemsText;
    }

    text += `\n<b>Detalles del pago</b>\n`;
    text += `Pedido: $${storeSubtotal.toFixed(2)}\n`;
    text += `Comisión: $${commissionAmount.toFixed(2)}\n`;
    text += `Delivery: $${deliveryCost.toFixed(2)}\n`;
    if (creditUsed > 0) {
        text += `🎁 Crédito aplicado: -$${creditUsed.toFixed(2)}\n`;
    }
    text += `\n`;

    text += `${paymentMethodText}\n`;

    // Mostrar "Valor a cobrar" solo si hay efectivo involucrado y no es solo transferencia
    if (paymentMethod === 'cash') {
        text += `💰 Valor a cobrar: $${total.toFixed(2)}\n`;
    } else if (paymentMethod === 'mixed') {
        const cashAmount = orderData.payment?.cashAmount || 0;
        if (cashAmount > 0) {
            text += `💰 Valor a cobrar: $${cashAmount.toFixed(2)}\n`;
        }
    }

    if (isAdminNewOrder) {
        text = `🚀 <b>¡NUEVA ORDEN EN FUDDI!</b>\nTienda: <b>${businessName}</b>\n\n${text}`;
    }

    return { text, mapsLink, locationImageLink };
}

/**
 * Función genérica para enviar mensajes de Telegram
 * Valida respuesta y maneja errores correctamente
 */
async function sendTelegramMessageGeneric(token, chatId, text, replyMarkup = null, linkPreviewOptions = null) {
    try {
        // VALIDAR TOKEN
        if (!token) {
            console.error('❌ [Telegram] Token de Telegram no configurado. Verifique las variables de entorno.');
            return null;
        }

        // VALIDAR TOKEN NO TENGA ESPACIOS
        if (token !== token.trim()) {
            console.error('❌ [Telegram] Token tiene espacios al inicio o final. Limpiando...');
            token = token.trim();
        }

        // VALIDAR FORMATO DE TOKEN (debe empezar con números seguidos de :)
        if (!token.includes(':') || token.split(':').length !== 2) {
            console.error('❌ [Telegram] Formato de token inválido. Esperado: "botid:token"');
            return null;
        }

        // VALIDAR CHAT ID
        if (!chatId) {
            console.warn('⚠️ [Telegram] Chat ID vacío o indefinido');
            return null;
        }

        // Convertir chatId a número si es string
        const numericChatId = typeof chatId === 'string' ? parseInt(chatId, 10) : chatId;
        if (isNaN(numericChatId)) {
            console.warn('⚠️ [Telegram] Chat ID no es un número válido:', chatId);
            return null;
        }

        const botId = token.substring(0, token.indexOf(':'));
        const url = `https://api.telegram.org/bot${token}/sendMessage`;
        console.log(`📤 [Telegram-Generic] Bot: ${botId} | Chat: ${numericChatId} | URL longitud: ${url.length}`);
        console.log(`📤 [Telegram-Generic] Intentando conexión a Telegram...`);

        const data = {
            chat_id: numericChatId,
            text: text,
            parse_mode: 'HTML'
        };
        if (replyMarkup) {
            data.reply_markup = replyMarkup;
        }
        if (linkPreviewOptions) {
            data.link_preview_options = linkPreviewOptions;
        }

        console.log(`📤 [Telegram-Generic] Enviando payload. Tamaño: ${JSON.stringify(data).length} bytes`);

        const startTime = Date.now();
        const response = await axios.post(url, data, {
            timeout: 10000  // 10 segundos timeout
        });
        const duration = Date.now() - startTime;

        const responseData = response.data;
        console.log(`✅ [Telegram-Generic] Respuesta recibida en ${duration}ms. Status HTTP: ${response.status}`);
        console.log(`✅ [Telegram-Generic] Response.ok: ${responseData.ok}, tiene result: ${!!responseData.result}`);

        // Validar que la respuesta fue exitosa (ok: true en Telegram API)
        if (!responseData.ok) {
            console.error('❌ [Telegram] Error en respuesta de Telegram:', {
                chatId: numericChatId,
                botId: botId,
                ok: responseData.ok,
                errorCode: responseData.error_code,
                description: responseData.description
            });
            return responseData; // Retornar igual para análisis downstream
        }

        const messageId = responseData.result?.message_id;
        console.log(`✅ [Telegram] Mensaje enviado exitosamente. Bot: ${botId} | Chat: ${numericChatId} | Message ID: ${messageId}`);
        return responseData;
    } catch (error) {
        // Fallback: Si el error es HTML mal formado, reintentar sin HTML
        const errorDesc = error.response?.data?.description || '';
        if (error.response?.status === 400 && errorDesc.includes("can't parse entities")) {
            console.warn(`⚠️ [Telegram] Error parseando HTML detectado: "${errorDesc}". Reintentando sin parse_mode...`);
            try {
                const dataNoHtml = {
                    chat_id: error.config.data ? JSON.parse(error.config.data).chat_id : text,
                    text: text.replace(/<[^>]+>/g, ''), // Strip raw HTML tags for readable plain text
                };
                if (replyMarkup) dataNoHtml.reply_markup = replyMarkup;

                const retryResponse = await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, dataNoHtml, { timeout: 10000 });
                console.log(`✅ [Telegram] Mensaje fallback enviado exitosamente sin HTML.`);
                return retryResponse.data;
            } catch (retryError) {
                console.error(`❌ [Telegram] Fallback sin HTML también falló:`, retryError.response?.data || retryError.message);
            }
        }

        console.error('❌ [Telegram] Error enviando mensaje:', {
            chatId: chatId,
            token: token ? `${token.substring(0, 10)}...` : 'null',
            statusCode: error.response?.status,
            errorData: error.response?.data,
            errorCode: error.code,
            errorMessage: error.message,
            errorType: error.constructor?.name,
            isTimeout: error.code === 'ECONNABORTED',
            isNetworkError: error.code === 'ENOTFOUND' || error.code === 'ECONNREFUSED'
        });
        return null;
    }
}

/**
 * Enviar mensaje usando el bot de Tienda
 */
async function sendStoreTelegramMessage(chatId, text, replyMarkup = null, linkPreviewOptions = null) {
    if (!STORE_BOT_TOKEN) {
        console.error('❌ [Telegram] STORE_BOT_TOKEN no configurado. No se puede enviar mensaje a tienda.');
        return null;
    }
    return sendTelegramMessageGeneric(STORE_BOT_TOKEN, chatId, text, replyMarkup, linkPreviewOptions);
}

/**
 * Eliminar un mensaje de Telegram genérico
 */
async function deleteTelegramMessageGeneric(token, chatId, messageId) {
    if (!token) {
        console.error('❌ [Telegram-Delete] Token no proporcionado');
        return false;
    }
    if (!chatId || !messageId) {
        console.warn('⚠️ [Telegram-Delete] chatId o messageId no especificado:', { chatId, messageId });
        return false;
    }
    const numericChatId = typeof chatId === 'string' ? parseInt(chatId, 10) : chatId;
    const numericMessageId = typeof messageId === 'string' ? parseInt(messageId, 10) : messageId;

    try {
        const url = `https://api.telegram.org/bot${token}/deleteMessage`;
        const response = await axios.post(url, {
            chat_id: numericChatId,
            message_id: numericMessageId
        }, { timeout: 10000 });

        if (response.data && response.data.ok) {
            console.log(`🗑️ [Telegram-Delete] Mensaje ${numericMessageId} en chat ${numericChatId} eliminado exitosamente.`);
            return true;
        } else {
            console.warn(`⚠️ [Telegram-Delete] Telegram retornó respuesta no exitosa:`, response.data);
            return false;
        }
    } catch (error) {
        const errDesc = error.response?.data?.description || error.message;
        console.warn(`⚠️ [Telegram-Delete] No se pudo eliminar mensaje ${numericMessageId} en chat ${numericChatId}: ${errDesc}`);
        return false;
    }
}

/**
 * Eliminar mensaje enviado por el bot de Tienda
 */
async function deleteStoreTelegramMessage(chatId, messageId) {
    if (!STORE_BOT_TOKEN) {
        console.error('❌ [Telegram] STORE_BOT_TOKEN no configurado. No se puede eliminar mensaje.');
        return false;
    }
    return deleteTelegramMessageGeneric(STORE_BOT_TOKEN, chatId, messageId);
}

/**
 * Enviar mensaje usando el bot de Delivery
 */
async function sendDeliveryTelegramMessage(chatId, text, replyMarkup = null, linkPreviewOptions = null) {
    if (!DELIVERY_BOT_TOKEN) {
        console.error('❌ [Telegram] DELIVERY_BOT_TOKEN no configurado. No se puede enviar mensaje a delivery.');
        return null;
    }
    return sendTelegramMessageGeneric(DELIVERY_BOT_TOKEN, chatId, text, replyMarkup, linkPreviewOptions);
}

/**
 * Enviar mensaje usando el bot de Cliente
 */
async function sendCustomerTelegramMessage(chatId, text, replyMarkup = null, linkPreviewOptions = null) {
    if (!CUSTOMER_BOT_TOKEN) {
        console.error('❌ [Telegram] CUSTOMER_BOT_TOKEN no configurado. No se puede enviar mensaje a cliente.');
        return null;
    }
    return sendTelegramMessageGeneric(CUSTOMER_BOT_TOKEN, chatId, text, replyMarkup, linkPreviewOptions);
}

/**
 * Enviar mensaje usando el bot de Admin
 */
async function sendAdminTelegramMessage(text, replyMarkup = null, linkPreviewOptions = null) {
    if (!ADMIN_BOT_TOKEN) {
        console.error('❌ [Telegram] ADMIN_BOT_TOKEN no configurado. No se puede enviar mensaje a admin.');
        return null;
    }

    try {
        // Obtener el Chat ID del admin desde Firestore
        const adminDoc = await admin.firestore().collection('settings').doc('admin_telegram').get();
        if (!adminDoc.exists || !adminDoc.data().chatId) {
            console.warn('⚠️ [Telegram] Chat ID de admin no encontrado en settings/admin_telegram. No se puede enviar mensaje.');
            return null;
        }

        const chatId = adminDoc.data().chatId;
        return sendTelegramMessageGeneric(ADMIN_BOT_TOKEN, chatId, text, replyMarkup, linkPreviewOptions);
    } catch (error) {
        console.error('❌ [Telegram] Error al enviar mensaje a admin:', error);
        return null;
    }
}

function formatCheckInAdminDate(dateStr) {
    let targetDateStr = dateStr;
    if (!targetDateStr) {
        targetDateStr = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Guayaquil',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(new Date());
    }
    const parts = targetDateStr.split('-');
    let dateObj = new Date();
    if (parts.length === 3) {
        dateObj = new Date(Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0));
    }
    const days = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    const months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

    const dayName = days[dateObj.getUTCDay()];
    const dayNum = dateObj.getUTCDate();
    const monthName = months[dateObj.getUTCMonth()];

    return `hoy ${dayName} ${dayNum} de ${monthName}`;
}

async function sendAdminCheckInNotificationFunction(storeName, dateStr, source = 'Telegram', action = 'open') {
    try {
        const token = ADMIN_BOT_TOKEN || STORE_BOT_TOKEN;
        if (!token) {
            console.warn('⚠️ [Admin Check-in Telegram] No se encontró bot token de Telegram.');
            return;
        }

        let adminChatId = process.env.ADMIN_TELEGRAM_CHAT_ID || process.env.TELEGRAM_ADMIN_CHAT_ID;
        if (!adminChatId) {
            const docSnap = await admin.firestore().collection('settings').doc('admin_telegram').get();
            if (docSnap.exists) {
                adminChatId = docSnap.data().chatId;
            }
        }

        if (!adminChatId) {
            console.warn('⚠️ [Admin Check-in Telegram] No se encontró Chat ID de Admin.');
            return;
        }

        const formattedDate = formatCheckInAdminDate(dateStr);
        let text = '';
        if (action === 'open') {
            text = `🟢 *${storeName}* ha hecho check-in (Abierto) para ${formattedDate} desde ${source}`;
        } else if (action === 'closed' || action === 'close') {
            text = `🔴 *${storeName}* ha confirmado MANTENER CERRADA la tienda para ${formattedDate} desde ${source}`;
        } else if (action === 'desconfirm') {
            text = `🔄 *${storeName}* ha DESCONFIRMADO su check-in para ${formattedDate} desde ${source}`;
        } else {
            text = `ℹ️ *${storeName}* ha actualizado su estado de check-in para ${formattedDate} desde ${source}`;
        }

        await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, {
            chat_id: adminChatId,
            text: text,
            parse_mode: 'Markdown'
        });
        console.log(`✅ [Check-in Webhook] Notificación a admin enviada: ${text}`);
    } catch (err) {
        console.error('❌ Error enviando notificación a admin de check-in:', err.message);
    }
}

/**
 * Manejador de callbacks de Check-in Diario en Telegram
 */
async function handleTelegramCheckInCallback(callbackQuery, actionType, businessId, dateStr) {
    const callbackId = callbackQuery.id;
    const chatId = callbackQuery.message?.chat?.id;
    const messageId = callbackQuery.message?.message_id;

    if (!businessId || !dateStr) {
        console.warn('⚠️ [Check-in Webhook] Datos incompletos en callback_data');
        return;
    }

    try {
        const businessRef = admin.firestore().collection('businesses').doc(businessId);
        const docSnap = await businessRef.get();

        if (!docSnap.exists) {
            console.warn(`⚠️ [Check-in Webhook] Negocio ${businessId} no encontrado`);
            return;
        }

        const businessData = docSnap.data();
        const storeName = businessData.name || 'Tu tienda';
        const isOpening = actionType === 'checkin_open';
        const targetStatus = isOpening ? 'open' : 'closed';

        // Actualizar Firestore
        const updatePayload = {
            dailyCheckInState: {
                ...businessData.dailyCheckInState,
                date: dateStr,
                status: targetStatus,
                respondedAt: new Date().toISOString()
            },
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
        };

        if (isOpening && businessData.manualStoreStatus === 'closed') {
            updatePayload.manualStoreStatus = null;
            updatePayload.manualStatusExpiry = null;
        }

        await businessRef.update(updatePayload);

        // Notificar al Admin por Telegram en todas las respuestas
        const adminAction = isOpening ? 'open' : 'closed';
        await sendAdminCheckInNotificationFunction(storeName, dateStr, 'Telegram', adminAction);

        // Notificación nativa emergente en Telegram (banner sin abrir navegador)
        const alertText = isOpening
            ? `🟢 ${storeName} confirmada como ABIERTA`
            : `🔴 ${storeName} confirmada como CERRADA`;

        try {
            const answerUrl = `https://api.telegram.org/bot${STORE_BOT_TOKEN}/answerCallbackQuery`;
            await axios.post(answerUrl, {
                callback_query_id: callbackId,
                text: alertText,
                show_alert: false
            });
        } catch (e) {
            console.error('Error enviando answerCallbackQuery para check-in:', e.message);
        }

        // Editar el mensaje en Telegram
        let text = '';
        let replyMarkup = { inline_keyboard: [] };

        if (isOpening) {
            text = `🟢 <b>Tienda Confirmada como ABIERTA</b>\n\n¡Excelente! Tu tienda <b>${storeName}</b> ha sido habilitada y está lista para recibir pedidos hoy (<b>${dateStr}</b>). 🚀`;
        } else {
            text = `🔴 <b>Tienda Confirmada como CERRADA</b>\n\nTu tienda <b>${storeName}</b> se mantendrá cerrada por el día de hoy (<b>${dateStr}</b>).`;
            replyMarkup = {
                inline_keyboard: [
                    [
                        { text: '🟢 Abrir Tienda Ahora', callback_data: `checkin_open|${businessId}|${dateStr}` }
                    ]
                ]
            };
        }

        if (chatId && messageId && STORE_BOT_TOKEN) {
            try {
                const editUrl = `https://api.telegram.org/bot${STORE_BOT_TOKEN}/editMessageText`;
                await axios.post(editUrl, {
                    chat_id: chatId,
                    message_id: messageId,
                    text: text,
                    parse_mode: 'HTML',
                    reply_markup: replyMarkup
                });
                console.log(`✅ [Check-in Webhook] Mensaje editado exitosamente en chat ${chatId}`);
            } catch (editErr) {
                console.error(`❌ [Check-in Webhook] Error editando mensaje de check-in:`, editErr.response?.data || editErr.message);
            }
        }
    } catch (error) {
        console.error('❌ Error en handleTelegramCheckInCallback:', error);
    }
}

/**
 * Webhook para el bot de TIENDA
 */
async function handleStoreWebhook(req, res) {
    try {
        const update = req.body;
        console.log('📬 Store Bot Update:', JSON.stringify(update));

        if (update.message && update.message.text) {
            const text = update.message.text;
            const chatId = update.message.chat.id;

            if (text.startsWith('/start')) {
                const entityId = text.split(' ')[1];
                if (entityId) {
                    try {
                        const businessDoc = await admin.firestore().collection('businesses').doc(entityId).get();

                        if (businessDoc.exists) {
                            const chatIdStr = chatId.toString();
                            const chatInfo = update.message.chat || {};
                            const fromInfo = update.message.from || {};
                            const accountMeta = {
                                chatId: chatIdStr,
                                firstName: chatInfo.first_name || fromInfo.first_name || '',
                                lastName: chatInfo.last_name || fromInfo.last_name || '',
                                username: chatInfo.username || fromInfo.username || '',
                                title: chatInfo.title || '',
                                type: chatInfo.type || 'private',
                                linkedAt: new Date().toISOString()
                            };
                            await admin.firestore().collection('businesses').doc(entityId).update({
                                telegramChatIds: admin.firestore.FieldValue.arrayUnion(chatIdStr),
                                [`telegramAccounts.${chatIdStr}`]: accountMeta
                            });
                            const businessName = businessDoc.data().name || 'Tu tienda';
                            await sendStoreTelegramMessage(chatId, `✅ <b>¡Vinculación Exitosa!</b>\n\n<b>${businessName}</b> ahora enviará notificaciones de nuevos pedidos a este chat.\n\n(Puedes vincular múltiples cuentas usando el mismo link)`);
                        } else {
                            await sendStoreTelegramMessage(chatId, "❌ No se encontró la tienda. Este bot es solo para tiendas. Si eres repartidor, usa el bot @fuddi_delivery_bot");
                        }
                    } catch (error) {
                        console.error('Error vinculando tienda:', error);
                        await sendStoreTelegramMessage(chatId, "❌ Hubo un error al vincular tu cuenta.");
                    }
                } else {
                    await sendStoreTelegramMessage(chatId, "¡Hola! Para vincular tu tienda, usa el botón 'Vincular Telegram' en tu panel de administración.");
                }
            }
        } else if (update.callback_query) {
            const callbackQuery = update.callback_query;
            const data = callbackQuery.data;
            const chatId = callbackQuery.message.chat.id;
            const messageId = callbackQuery.message.message_id;

            const [actionType, param1, param2] = data.split('|');
            const token = param1;

            if (actionType === 'checkin_open' || actionType === 'checkin_close') {
                console.log(`☀️ [Store Webhook] Procesando check-in callback: ${actionType} para negocio ${param1}`);
                await handleTelegramCheckInCallback(callbackQuery, actionType, param1, param2);
                return res.status(200).send('OK');
            }

            // Store Bot maneja confirmaciones, descartes y preparando de negocio
            if (actionType.startsWith('biz_') || actionType === 'store_preparing') {
                const action = actionType; // biz_confirm, biz_discard, store_preparing
                const result = await processOrderAction(token, action);

                // Responder de inmediato al callback para quitar el spinner en Telegram
                const answerUrl = `https://api.telegram.org/bot${STORE_BOT_TOKEN}/answerCallbackQuery`;
                let answerText = "Acción procesada";
                if (action === 'biz_confirm') answerText = "✅ Pedido Aceptado";
                else if (action === 'biz_discard') answerText = "❌ Pedido Rechazado";
                else if (action === 'store_preparing') answerText = "👨‍🍳 En preparación";

                await axios.post(answerUrl, {
                    callback_query_id: callbackQuery.id,
                    text: result.error ? `❌ ${result.error}` : answerText
                }).catch(err => console.warn('⚠️ Error enviando answerCallbackQuery:', err.message));

                if (result.error) {
                    await sendStoreTelegramMessage(chatId, `❌ Error: ${result.error}`);
                } else {
                    const orderId = result.orderId;
                    console.log(`⚠️ [Store Webhook] Procesando callback biz_confirm para orden ${orderId}`);

                    try {
                        const orderDoc = await admin.firestore().collection('orders').doc(orderId).get();
                        const orderData = orderDoc.data();
                        console.log(`📋 [Store Webhook] Orden recuperada. telegramBusinessMessages: ${JSON.stringify(orderData.telegramBusinessMessages)}`);

                        // ACCIÓN SINCRONIZADA PARA LA TIENDA
                        const businessName = await resolveBusinessName(orderData, 'Tienda');
                        let syncText = '';

                        if (orderData.status === 'ready') {
                            const customerName = orderData.customer?.name || 'Cliente';
                            const total = orderData.total || 0;
                            const paymentMethodText = getPaymentMethodText(orderData);
                            syncText = `<b>${businessName}</b> • ${customerName}\n` +
                                       `Total de pedido: $${total.toFixed(2)}\n` +
                                       `${paymentMethodText}\n\n` +
                                       `✅ <b>Listo</b>`;
                        } else {
                            const { text: telegramText } = await formatTelegramMessage({ ...orderData, id: orderId }, businessName, true);

                            const handlerName = callbackQuery.from.first_name || 'Alguien';
                            let finalStatusText = '';

                            if (action === 'biz_confirm') {
                                // Guardar quién confirmó y el origen telegram_bot
                                await admin.firestore().collection('orders').doc(orderId).update({ confirmedBy: handlerName, confirmationSource: 'telegram_bot' });
                                console.log(`✍️ [Store Webhook] Guardado confirmedBy: ${handlerName}`);

                                const deliveryName = result.assignedDeliveryName;
                                finalStatusText = `\n\n✅ <b>Pedido Confirmado por ${handlerName}</b>`;
                                if (deliveryName) {
                                    finalStatusText += `\n🛵 Repartidor asignado: <b>${deliveryName}</b> <i>.. Esperando confirmación</i>`;
                                }
                            } else if (action === 'store_preparing') {
                                finalStatusText = `\n\n👨‍🍳 <b>Pedido en preparación por ${handlerName}</b>`;
                            } else {
                                finalStatusText = `\n\n❌ <b>Pedido Cancelado por ${handlerName}</b>`;
                            }

                            syncText = telegramText + finalStatusText;
                        }

                        // Reconstruir botones para el nuevo estado
                        const appUrl = await getAppUrl();
                        const cleanAppUrl = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;
                        const preparingToken = Buffer.from(`${orderId}|store_preparing`).toString('base64');

                        let businessDataForWa = null;
                        if (orderData.businessId) {
                            try {
                                const bDoc = await admin.firestore().collection('businesses').doc(orderData.businessId).get();
                                if (bDoc.exists) businessDataForWa = bDoc.data();
                            } catch (bErr) {
                                console.warn('⚠️ Error obteniendo datos de negocio para botón WhatsApp:', bErr.message);
                            }
                        }
                        const whatsappText = await buildWhatsAppClipboardTextForOrder(orderData, businessDataForWa);
                        const waUrl = whatsappText ? `https://api.whatsapp.com/send?text=${encodeURIComponent(whatsappText)}` : '';
                        const waRow = waUrl ? [{ text: "📲 Enviar por WhatsApp", url: waUrl }] : [];

                        let nextReplyMarkup = null;

                        if (action === 'biz_confirm') {
                            nextReplyMarkup = {
                                inline_keyboard: [
                                    [
                                        { text: "👨‍🍳 Preparando", callback_data: `store_preparing|${preparingToken}` }
                                    ],
                                    ...(waRow.length > 0 ? [waRow] : []),
                                    [
                                        { text: "Más detalles", web_app: { url: `${cleanAppUrl}/tma?orderId=${orderId}` } }
                                    ]
                                ]
                            };
                        } else if (action === 'store_preparing') {
                            nextReplyMarkup = {
                                inline_keyboard: [
                                    ...(waRow.length > 0 ? [waRow] : []),
                                    [
                                        { text: "Más detalles", web_app: { url: `${cleanAppUrl}/tma?orderId=${orderId}` } }
                                    ]
                                ]
                            };
                        } else if (action === 'biz_discard') {
                            nextReplyMarkup = { inline_keyboard: [] };
                        }

                        // Mensajes a editar: los guardados en ordenData + el mensaje actual donde se hizo click
                        const businessMessages = Array.isArray(orderData.telegramBusinessMessages) ? [...orderData.telegramBusinessMessages] : [];
                        if (chatId && messageId && !businessMessages.some(m => String(m.chatId) === String(chatId) && Number(m.messageId) === Number(messageId))) {
                            businessMessages.push({ chatId, messageId });
                        }
                        console.log(`📝 [Store Webhook] Mensajes a editar: ${businessMessages.length}`);

                        // Actualizar TODOS los mensajes enviados a los administradores
                        const editUrl = `https://api.telegram.org/bot${STORE_BOT_TOKEN}/editMessageText`;
                        const updatePromises = businessMessages.map(msg => {
                            console.log(`📤 [Store Webhook] Editando: chat=${msg.chatId}, messageId=${msg.messageId}`);
                            const payload = {
                                chat_id: msg.chatId,
                                message_id: msg.messageId,
                                text: syncText,
                                parse_mode: 'HTML',
                                link_preview_options: { is_disabled: true }
                            };
                            if (nextReplyMarkup) {
                                payload.reply_markup = nextReplyMarkup;
                            }
                            return axios.post(editUrl, payload).then(response => {
                                console.log(`✅ [Store Webhook] Mensaje editado en chat ${msg.chatId}: ok=${response.data.ok}`);
                                return response;
                            }).catch(async err => {
                                const errorDesc = err.response?.data?.description || '';
                                if (errorDesc.includes("message is not modified")) {
                                    return;
                                }
                                if (err.response?.status === 400 && errorDesc.includes("can't parse entities")) {
                                    console.warn(`⚠️ [Store Webhook] HTML malformado detectado. Reintentando sin parse_mode...`);
                                    try {
                                        const fallbackPayload = {
                                            chat_id: msg.chatId,
                                            message_id: msg.messageId,
                                            text: syncText.replace(/<[^>]+>/g, ''),
                                            link_preview_options: { is_disabled: true }
                                        };
                                        if (nextReplyMarkup) {
                                            fallbackPayload.reply_markup = nextReplyMarkup;
                                        }
                                        return await axios.post(editUrl, fallbackPayload);
                                    } catch (retryErr) {
                                        console.error(`❌ [Store Webhook] Fallback falló en ${msg.chatId}:`, retryErr.message);
                                    }
                                }
                                console.error(`❌ [Store Webhook] Error editando en ${msg.chatId}:`, {
                                    messageId: msg.messageId,
                                    errorCode: err.response?.data?.error_code,
                                    description: err.response?.data?.description,
                                    message: err.message
                                });
                                return err;
                            });
                        });
                        const results = await Promise.allSettled(updatePromises);
                        console.log(`📊 [Store Webhook] Ediciones completadas: ${results.filter(r => r.status === 'fulfilled').length}/${businessMessages.length}`);

                    } catch (err) {
                        console.error('❌ Error updating business message:', err);
                    }
                }
            } else if (actionType.startsWith('order_')) {
                // Si llega una acción de delivery al Store Webhook, la procesamos
                // (útil por si se comparte el bot o los webhooks están cruzados)
                let action = actionType.replace('order_', '');
                console.log(`⚠️ [Store Webhook] Procesando acción de delivery (${action}) para orden desde Store Bot`);

                const result = await processOrderAction(token, action);

                if (result.error) {
                    await sendStoreTelegramMessage(chatId, `❌ Error: ${result.error}`);
                } else {
                    const orderId = result.orderId;
                    let statusLabel = '';
                    if (action === 'confirm') {
                        statusLabel = '✅ <b>Aceptado</b>';
                    } else if (action === 'on_way') {
                        statusLabel = '🛵 <b>En camino</b>';
                    } else if (action === 'delivered') {
                        statusLabel = '🏁 <b>Entregado</b>';
                    } else if (action === 'discard') {
                        statusLabel = '❌ <b>Descartado</b>';
                    }

                    try {
                        const orderDoc = await admin.firestore().collection('orders').doc(orderId).get();
                        if (orderDoc.exists) {
                            const orderData = orderDoc.data();
                            let businessName = 'Negocio';
                            if (orderData.businessId) {
                                const businessDoc = await admin.firestore().collection('businesses').doc(orderData.businessId).get();
                                if (businessDoc.exists) {
                                    businessName = businessDoc.data().name || businessName;
                                }
                            }

                            let newText = "";
                            let replyMarkup = undefined;
                            let linkPreviewOptions = { is_disabled: true };

                            if (action === 'delivered') {
                                const customerName = orderData.customer?.name || 'Cliente';
                                const { creditUsed, effectiveTotal: total } = getOrderFinancials(orderData);
                                const paymentMethodText = getPaymentMethodText(orderData);
                                const creditLine = creditUsed > 0 ? `🎁 Crédito aplicado: -$${creditUsed.toFixed(2)}\n` : '';

                                newText = `<b>${businessName}</b> • ${customerName}\n` +
                                    `${creditLine}Total de pedido: $${total.toFixed(2)}\n` +
                                    `${paymentMethodText}\n\n` +
                                    `✅ <b>Entregado</b>`;
                            } else if (action !== 'discard') {
                                let templateKey = 'delivery_accepted';
                                if (action === 'on_way') templateKey = 'delivery_on_way';

                                const { text: formattedText, mapsLink, locationImageLink } = await formatTelegramMessage({ ...orderData, id: orderId }, businessName, templateKey);
                                newText = formattedText + `\n\n${statusLabel}`;

                                replyMarkup = { inline_keyboard: [] };
                                const onWayToken = Buffer.from(`${orderId}|on_way`).toString('base64');
                                const deliveredToken = Buffer.from(`${orderId}|delivered`).toString('base64');

                                if (action === 'confirm') {
                                    replyMarkup.inline_keyboard.push([
                                        { text: "🛵 En camino", callback_data: `order_on_way|${onWayToken}` },
                                        { text: "✅ Entregada", callback_data: `order_delivered|${deliveredToken}` }
                                    ]);
                                } else if (action === 'on_way') {
                                    replyMarkup.inline_keyboard.push([
                                        { text: "✅ Entregada", callback_data: `order_delivered|${deliveredToken}` }
                                    ]);
                                }

                                if (locationImageLink) {
                                    linkPreviewOptions = {
                                        url: locationImageLink,
                                        prefer_large_media: true,
                                        show_above_text: true
                                    };
                                } else if (mapsLink) {
                                    linkPreviewOptions = {
                                        url: mapsLink,
                                        prefer_large_media: true,
                                        show_above_text: true
                                    };
                                }
                            } else {
                                const customerName = orderData.customer?.name || 'Cliente';
                                newText = `<b>${businessName}</b> · ${customerName}\n\nx Descartado`;
                            }

                            // Editar mensaje
                            const editUrl = `https://api.telegram.org/bot${STORE_BOT_TOKEN}/editMessageText`;
                            await axios.post(editUrl, {
                                chat_id: chatId,
                                message_id: messageId,
                                text: newText,
                                parse_mode: 'HTML',
                                reply_markup: replyMarkup,
                                link_preview_options: linkPreviewOptions
                            });
                        }
                    } catch (fetchError) {
                        console.error('Error fetching data/updating message in Store Webhook for delivery action:', fetchError);
                    }
                }

                // Responder al callback
                const answerUrl = `https://api.telegram.org/bot${STORE_BOT_TOKEN}/answerCallbackQuery`;
                let answerText = "Acción procesada";
                if (action === 'confirm') answerText = "Pedido Aceptado";
                else if (action === 'on_way') answerText = "Pedido En Camino";
                else if (action === 'delivered') answerText = "Pedido Entregado";
                else if (action === 'discard') answerText = "Pedido Descartado";

                await axios.post(answerUrl, {
                    callback_query_id: callbackQuery.id,
                    text: answerText
                });
            }
        }

        res.status(200).send('OK');
    } catch (error) {
        console.error('❌ Error en handleStoreWebhook:', error);
        if (req.body?.callback_query?.id && STORE_BOT_TOKEN) {
            try {
                await axios.post(`https://api.telegram.org/bot${STORE_BOT_TOKEN}/answerCallbackQuery`, {
                    callback_query_id: req.body.callback_query.id,
                    text: '⚠️ Error procesando acción'
                });
            } catch (_) {}
        }
        res.status(200).send('OK');
    }
}

/**
 * Actualizar el mensaje de Telegram del negocio cuando cambia el estado (ej: delivery acepta)
 */
async function updateBusinessTelegramMessage(orderData, orderId, hasBeenUpdated = false) {
    try {
        console.log(`🔄 [updateBusinessTelegramMessage] Iniciando actualización para orden ${orderId}`);

        const businessMessages = orderData.telegramBusinessMessages || [];
        console.log(`📋 [updateBusinessTelegramMessage] telegramBusinessMessages: ${JSON.stringify(businessMessages)}`);

        if (businessMessages.length === 0) {
            console.warn(`⚠️ [updateBusinessTelegramMessage] No hay mensajes guardados para editar en orden ${orderId}`);
            return;
        }

        const businessName = await resolveBusinessName(orderData, 'Tienda');
        let syncText = '';

        if (orderData.status === 'ready' || orderData.status === 'delivered') {
            const customerName = orderData.customer?.name || 'Cliente';
            const { creditUsed, effectiveTotal: total } = getOrderFinancials(orderData);
            const paymentMethodText = getPaymentMethodText(orderData);
            const statusLabel = orderData.status === 'delivered' ? 'Entregado' : 'Listo';
            const creditLine = creditUsed > 0 ? `🎁 Crédito aplicado: -$${creditUsed.toFixed(2)}\n` : '';

            syncText = `<b>${businessName}</b> • ${customerName}\n` +
                       `${creditLine}Total de pedido: $${total.toFixed(2)}\n` +
                       `${paymentMethodText}\n\n` +
                       `✅ <b>${statusLabel}</b>`;

            if (orderData.status === 'delivered') {
                deleteBusinessReminderTelegramMessages(orderData, orderId).catch(err => {
                    console.error(`❌ [updateBusinessTelegramMessage] Error borrando recordatorios para orden ${orderId}:`, err);
                });
            }
        } else {
            const { text: telegramText } = await formatTelegramMessage({ ...orderData, id: orderId }, businessName, true);

            let handlerName = orderData.confirmedBy;
            if (!handlerName) {
                if (orderData.confirmationSource === 'email') handlerName = 'Correo';
                else if (orderData.confirmationSource === 'app') handlerName = 'Dashboard';
                else if (orderData.confirmationSource === 'telegram_bot') handlerName = 'Telegram';
                else handlerName = 'Tienda';
            }
            let finalStatusText = '';

            // Reconstruir el estado
            if (orderData.status !== 'cancelled') {
                finalStatusText = `\n\n✅ <b>Pedido Confirmado por ${handlerName}</b>`;

                if (orderData.delivery?.assignedDelivery) {
                    // Necesitamos el nombre del delivery
                    let deliveryName = 'Repartidor';
                    try {
                        const deliveryDoc = await admin.firestore().collection('deliveries').doc(orderData.delivery.assignedDelivery).get();
                        if (deliveryDoc.exists) {
                            deliveryName = deliveryDoc.data().nombres;
                        }
                    } catch (e) {
                        console.error('Error fetching delivery name for update:', e);
                    }

                    finalStatusText += `\n🛵 Repartidor asignado: <b>${deliveryName}</b>`;

                    // Estado de aceptación del delivery
                    if (orderData.delivery.acceptanceStatus === 'accepted') {
                        finalStatusText += ` ✅ Confirmado`;
                    } else {
                        finalStatusText += ` <i>.. Esperando confirmación</i>`;
                    }
                }
            } else {
                finalStatusText = `\n\n❌ <b>Pedido Cancelado por ${handlerName}</b>`;
            }

            syncText = telegramText + finalStatusText;
            if (hasBeenUpdated) {
                syncText += `\n\n⚠️ <i>Datos del pedido actualizados</i>`;
            }
        }
        console.log(`📝 [updateBusinessTelegramMessage] Texto preparado. Longitud: ${syncText.length}`);

        const editUrl = `https://api.telegram.org/bot${STORE_BOT_TOKEN}/editMessageText`;
        console.log(`🔗 [updateBusinessTelegramMessage] URL de edición: ${editUrl.substring(0, 50)}...`);

        // Botonera actualizada: remueve botones de acción (Aceptar/Descartar) y deja botón de WhatsApp, Copiar y Mini App
        const appUrl = await getAppUrl();
        const cleanAppUrl = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;

        let businessDataForWa = null;
        if (orderData.businessId) {
            try {
                const bDoc = await admin.firestore().collection('businesses').doc(orderData.businessId).get();
                if (bDoc.exists) businessDataForWa = bDoc.data();
            } catch (bErr) {
                console.warn('⚠️ Error obteniendo datos de negocio para botón WhatsApp en update:', bErr.message);
            }
        }
        const isCancelled = orderData.status === 'cancelled';
        const whatsappText = await buildWhatsAppClipboardTextForOrder(orderData, businessDataForWa);
        const waUrl = whatsappText ? `https://api.whatsapp.com/send?text=${encodeURIComponent(whatsappText)}` : '';
        const waRow = (!isCancelled && waUrl) ? [{ text: "📲 Enviar por WhatsApp", url: waUrl }] : [];

        const replyMarkup = {
            inline_keyboard: [
                ...(waRow.length > 0 ? [waRow] : []),
                [
                    { text: "Más detalles", web_app: { url: `${cleanAppUrl}/tma?orderId=${orderId}` } }
                ]
            ]
        };

        const updatePromises = businessMessages.map(msg => {
            console.log(`📤 [updateBusinessTelegramMessage] Editando mensaje en chat ${msg.chatId}, messageId ${msg.messageId}`);
            return axios.post(editUrl, {
                chat_id: msg.chatId,
                message_id: msg.messageId,
                text: syncText,
                parse_mode: 'HTML',
                reply_markup: replyMarkup,
                link_preview_options: { is_disabled: true }
            }).then(response => {
                console.log(`✅ [updateBusinessTelegramMessage] Mensaje actualizado en chat ${msg.chatId}: ${response.data.ok}`);
                return response;
            }).catch(async err => {
                const errorDesc = err.response?.data?.description || '';
                if (err.response?.status === 400 && errorDesc.includes("can't parse entities")) {
                    console.warn(`⚠️ [updateBusinessTelegramMessage] HTML malformado. Reintentando sin parse_mode...`);
                    try {
                        return await axios.post(editUrl, {
                            chat_id: msg.chatId,
                            message_id: msg.messageId,
                            text: syncText.replace(/<[^>]+>/g, ''),
                            reply_markup: replyMarkup,
                            link_preview_options: { is_disabled: true }
                        });
                    } catch (retryErr) {
                        console.error(`❌ [updateBusinessTelegramMessage] Fallback falló en ${msg.chatId}:`, retryErr.message);
                    }
                }
                throw err;
            });
        });
        const results = await Promise.allSettled(updatePromises);
        const successful = results.filter(r => r.status === 'fulfilled').length;
        const failed = results.filter(r => r.status === 'rejected').length;
        console.log(`📊 [updateBusinessTelegramMessage] Actualización completada. Exitosos: ${successful}, Fallidos: ${failed}`);

    } catch (error) {
        console.error('❌ Error en updateBusinessTelegramMessage:', error);
    }
}

/**
 * Actualizar el mensaje de Telegram del administrador cuando cambia la orden
 */
async function updateAdminTelegramMessage(orderData, orderId, hasBeenUpdated = false) {
    try {
        console.log(`🔄 [updateAdminTelegramMessage] Iniciando actualización para orden ${orderId}`);

        const adminMsg = orderData.telegramAdminMessage;
        if (!adminMsg || !adminMsg.chatId || !adminMsg.messageId) {
            console.warn(`⚠️ [updateAdminTelegramMessage] No hay referencia de mensaje de admin para orden ${orderId}`);
            return;
        }

        if (!ADMIN_BOT_TOKEN) {
            console.error(`❌ [updateAdminTelegramMessage] ADMIN_BOT_TOKEN no configurado`);
            return;
        }

        // Obtener datos del negocio
        let businessData = {};
        if (orderData.businessId) {
            const businessDoc = await admin.firestore().collection('businesses').doc(orderData.businessId).get();
            if (businessDoc.exists) businessData = businessDoc.data();
        }
        const businessName = businessData.name || 'Tienda';

        // Formatear el mensaje
        let syncText = '';
        let replyMarkup = null;
        const isConfirmedOrLater = orderData.status !== 'pending' && orderData.status !== 'borrador';

        if (isConfirmedOrLater) {
            const customerName = orderData.customer?.name || 'No especificado';
            const { subtotal: subtotalVal, deliveryCost: deliveryCostVal, creditUsed, effectiveTotal } = getOrderFinancials(orderData);
            const commissionVal = orderData.items?.reduce((sum, item) => {
                const itemCommission = item.commission || 0;
                return sum + (itemCommission * (item.quantity || 1));
            }, 0) || 0;

            const paymentMethod = orderData.payment?.method || 'No especificado';
            let paymentMethodText = 'No especificado';
            if (paymentMethod === 'cash') paymentMethodText = '💵 Efectivo';
            else if (paymentMethod === 'transfer') paymentMethodText = '🏦 Transferencia';
            else if (paymentMethod === 'mixed') paymentMethodText = '💳 Mixto';

            const statusLabel = ({
                pending: 'Pendiente',
                confirmed: 'Confirmado',
                preparing: 'Preparando',
                ready: 'Listo',
                on_way: 'En camino',
                delivered: 'Entregado',
                cancelled: 'Cancelado',
                borrador: 'Borrador'
            })[orderData.status] || (orderData.status || 'Confirmado');

            const creditLine = creditUsed > 0 ? `🎁 Crédito aplicado: -$${creditUsed.toFixed(2)}\n` : '';
            const cobrarLine = paymentMethod === 'cash'
                ? `\n💰 Valor a cobrar: $${effectiveTotal.toFixed(2)}`
                : (paymentMethod === 'mixed' && (orderData.payment?.cashAmount || 0) > 0
                    ? `\n💰 Valor a cobrar: $${(orderData.payment.cashAmount || 0).toFixed(2)}`
                    : '');

            syncText = `Tienda: ${businessName}\n` +
                       `Cliente: ${customerName}\n\n` +
                       `<b>Detalles del pago</b>\n` +
                       `Pedido: $${subtotalVal.toFixed(2)}\n` +
                       `Comisión: $${commissionVal.toFixed(2)}\n` +
                       `Delivery: $${deliveryCostVal.toFixed(2)}\n` +
                       `${creditLine}\n` +
                       `${paymentMethodText}${cobrarLine}\n\n` +
                       `${statusLabel}`;

            if (hasBeenUpdated) {
                syncText += `\n\n⚠️ <i>Datos del pedido actualizados</i>`;
            }

            const appUrl = await getAppUrl();
            const cleanAppUrl = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;

            replyMarkup = {
                inline_keyboard: [
                    [
                        { text: "📱 Gestionar Pedido (Mini App)", web_app: { url: `${cleanAppUrl}/tma?orderId=${orderId}` } }
                    ]
                ]
            };
        } else {
            const { text: telegramText } = await formatTelegramMessage({ ...orderData, id: orderId }, businessName, 'admin_to_store', businessData);
            syncText = telegramText;
            if (hasBeenUpdated) {
                syncText += `\n\n⚠️ <i>Datos del pedido actualizados</i>`;
            }

            const appUrl = await getAppUrl();
            const cleanAppUrl = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;
            const waUrls = await generateWhatsAppUrlsForOrder(businessData, orderData, orderId);

            replyMarkup = {
                inline_keyboard: [
                    [
                        { text: "📱 Gestionar Pedido (Mini App)", web_app: { url: `${cleanAppUrl}/tma?orderId=${orderId}` } }
                    ]
                ]
            };

            const waRow = [];
            if (waUrls.customer) {
                waRow.push({ text: "💬 WhatsApp Cliente", url: waUrls.customer });
            }
            if (waUrls.store) {
                waRow.push({ text: "🏪 WhatsApp Tienda", url: waUrls.store });
            }
            if (waUrls.delivery) {
                waRow.push({ text: "🛵 WhatsApp Delivery", url: waUrls.delivery });
            }

            if (waRow.length > 0) {
                replyMarkup.inline_keyboard.push(waRow);
            }
        }

        const editUrl = `https://api.telegram.org/bot${ADMIN_BOT_TOKEN}/editMessageText`;
        try {
            await axios.post(editUrl, {
                chat_id: adminMsg.chatId,
                message_id: adminMsg.messageId,
                text: syncText,
                parse_mode: 'HTML',
                link_preview_options: { is_disabled: true },
                reply_markup: replyMarkup
            });
            console.log(`✅ [updateAdminTelegramMessage] Mensaje de admin actualizado para orden ${orderId}`);
        } catch (editError) {
            const errorDesc = editError.response?.data?.description || '';
            if (errorDesc.includes('message is not modified')) {
                console.log(`ℹ️ [updateAdminTelegramMessage] Mensaje sin cambios para orden ${orderId}, no se modificó.`);
                return;
            }
            if (editError.response?.status === 400 && errorDesc.includes("can't parse entities")) {
                console.warn(`⚠️ [updateAdminTelegramMessage] HTML malformado. Reintentando sin parse_mode...`);
                try {
                    await axios.post(editUrl, {
                        chat_id: adminMsg.chatId,
                        message_id: adminMsg.messageId,
                        text: syncText.replace(/<[^>]+>/g, ''),
                        link_preview_options: { is_disabled: true },
                        reply_markup: replyMarkup
                    });
                    console.log(`✅ [updateAdminTelegramMessage] Fallback sin HTML exitoso para orden ${orderId}`);
                } catch (retryErr) {
                    console.error(`❌ [updateAdminTelegramMessage] Fallback también falló:`, retryErr.message);
                }
                return;
            }
            console.error(`❌ [updateAdminTelegramMessage] Error editando mensaje de admin:`, editError.response?.data || editError.message);
        }
    } catch (error) {
        console.error(`❌ Error en updateAdminTelegramMessage para orden ${orderId}:`, error);
    }
}

/**
 * Webhook para el bot de DELIVERY
 */
async function handleDeliveryWebhook(req, res) {
    try {
        const update = req.body;
        console.log('📬 Delivery Bot Update:', JSON.stringify(update));

        if (update.message && update.message.text) {
            const text = update.message.text;
            const chatId = update.message.chat.id;

            if (text.startsWith('/start')) {
                const entityId = text.split(' ')[1];
                if (entityId) {
                    try {
                        const deliveryDoc = await admin.firestore().collection('deliveries').doc(entityId).get();

                        if (deliveryDoc.exists) {
                            await admin.firestore().collection('deliveries').doc(entityId).update({
                                telegramChatId: chatId.toString()
                            });
                            await sendDeliveryTelegramMessage(chatId, "✅ <b>¡Vinculación Exitosa!</b>\n\nDesde ahora recibirás las notificaciones de nuevos pedidos aquí.");
                        } else {
                            await sendDeliveryTelegramMessage(chatId, "❌ No se encontró tu perfil de delivery. Si eres una tienda, usa el bot antiguo.");
                        }
                    } catch (error) {
                        console.error('Error vinculando delivery:', error);
                        await sendDeliveryTelegramMessage(chatId, "❌ Hubo un error al vincular tu cuenta.");
                    }
                } else {
                    await sendDeliveryTelegramMessage(chatId, "¡Hola! Para vincular tu cuenta, usa el botón 'Vincular Telegram' en tu app de delivery.");
                }
            }
        } else if (update.callback_query) {
            const callbackQuery = update.callback_query;
            const data = callbackQuery.data;
            const chatId = callbackQuery.message.chat.id;
            const messageId = callbackQuery.message.message_id;

            console.log(`Processing callback: ${data} from ${chatId}`);

            const answerUrl = `https://api.telegram.org/bot${DELIVERY_BOT_TOKEN}/answerCallbackQuery`;
            let answerText = "Acción procesada";

            try {
                const [actionType, token] = data.split('|');

                let result;
                let action;

                if (actionType.startsWith('biz_') || actionType === 'store_preparing') {
                    // Si llega una acción de tienda al Delivery Webhook, la procesamos
                    // (útil por si se comparte el bot o los webhooks están cruzados)
                    action = actionType;
                    console.log(`⚠️ [Delivery Webhook] Procesando acción de tienda (${action}) para orden desde Delivery Bot`);
                    result = await processOrderAction(token, action);

                    if (result.error) {
                        await sendDeliveryTelegramMessage(chatId, `❌ Error: ${result.error}`);
                    } else {
                        const orderId = result.orderId;
                        try {
                            const orderDoc = await admin.firestore().collection('orders').doc(orderId).get();
                            const orderData = orderDoc.data();
                            const businessName = await resolveBusinessName(orderData, 'Tienda');
                            let syncText = '';

                            if (orderData.status === 'ready') {
                                const customerName = orderData.customer?.name || 'Cliente';
                                const total = orderData.total || 0;
                                const paymentMethodText = getPaymentMethodText(orderData);
                                syncText = `<b>${businessName}</b> • ${customerName}\n` +
                                           `Total de pedido: $${total.toFixed(2)}\n` +
                                           `${paymentMethodText}\n\n` +
                                           `✅ <b>Listo</b>`;
                            } else {
                                const { text: telegramText } = await formatTelegramMessage({ ...orderData, id: orderId }, businessName, true);

                                const handlerName = callbackQuery.from.first_name || 'Alguien';
                                let finalStatusText = '';

                                if (action === 'biz_confirm') {
                                    await admin.firestore().collection('orders').doc(orderId).update({ confirmedBy: handlerName, confirmationSource: 'telegram_bot' });
                                    const deliveryName = result.assignedDeliveryName;
                                    finalStatusText = `\n\n✅ <b>Pedido Confirmado por ${handlerName}</b>`;
                                    if (deliveryName) {
                                        finalStatusText += `\n🛵 Repartidor asignado: <b>${deliveryName}</b> <i>.. Esperando confirmación</i>`;
                                    }
                                } else if (action === 'store_preparing') {
                                    finalStatusText = `\n\n👨‍🍳 <b>Pedido en preparación por ${handlerName}</b>`;
                                } else {
                                    finalStatusText = `\n\n❌ <b>Pedido Cancelado por ${handlerName}</b>`;
                                }

                                syncText = telegramText + finalStatusText;
                            }
                            const businessMessages = orderData.telegramBusinessMessages || [];

                            // Editar usando el token de este bot (DELIVERY_BOT_TOKEN)
                            const editUrl = `https://api.telegram.org/bot${DELIVERY_BOT_TOKEN}/editMessageText`;
                            const updatePromises = businessMessages.map(msg => {
                                return axios.post(editUrl, {
                                    chat_id: msg.chatId,
                                    message_id: msg.messageId,
                                    text: syncText,
                                    parse_mode: 'HTML',
                                    link_preview_options: { is_disabled: true }
                                }).catch(async err => {
                                    const errorDesc = err.response?.data?.description || '';
                                    if (err.response?.status === 400 && errorDesc.includes("can't parse entities")) {
                                        try {
                                            return await axios.post(editUrl, {
                                                chat_id: msg.chatId,
                                                message_id: msg.messageId,
                                                text: syncText.replace(/<[^>]+>/g, ''),
                                                link_preview_options: { is_disabled: true }
                                            });
                                        } catch (retryErr) {
                                            console.error(`❌ [Delivery Webhook] Fallback falló en ${msg.chatId}:`, retryErr.message);
                                        }
                                    }
                                    return err;
                                });
                            });
                            await Promise.allSettled(updatePromises);
                        } catch (err) {
                            console.error('❌ Error updating business message in Delivery Webhook:', err);
                        }
                    }

                    // Responder al callback
                    const answerUrl = `https://api.telegram.org/bot${DELIVERY_BOT_TOKEN}/answerCallbackQuery`;
                    let answerText = "Acción procesada";
                    if (action === 'biz_confirm') answerText = "Pedido Aceptado";
                    else if (action === 'biz_discard') answerText = "Pedido Rechazado";
                    else if (action === 'store_preparing') answerText = "Pedido en preparación";

                    await axios.post(answerUrl, {
                        callback_query_id: callbackQuery.id,
                        text: answerText
                    });
                    return res.status(200).send('OK');
                }

                // Si es acción de delivery (order_*)
                action = actionType.replace('order_', '');
                result = await processOrderAction(token, action);

                if (result.error) {
                    console.error(`Error processing action ${action}: ${result.error}`);
                    await sendDeliveryTelegramMessage(chatId, `❌ Error: ${result.error}`);
                    answerText = `Error: ${result.error}`;
                } else {
                    const orderId = result.orderId;
                    let statusLabel = '';
                    if (action === 'confirm') {
                        statusLabel = '✅ <b>Aceptado</b>';
                        answerText = "Pedido Aceptado";
                    }
                    else if (action === 'on_way') {
                        statusLabel = '🛵 <b>En camino</b>';
                        answerText = "Pedido En Camino";
                    }
                    else if (action === 'delivered') {
                        statusLabel = '🏁 <b>Entregado</b>';
                        answerText = "Pedido Entregado";
                    }
                    else if (action === 'discard') {
                        statusLabel = '❌ <b>Descartado</b>';
                        answerText = "Pedido Descartado";
                    }

                    try {
                        // Obtener datos frescos
                        const orderDoc = await admin.firestore().collection('orders').doc(orderId).get();

                        if (orderDoc.exists) {
                            const orderData = orderDoc.data();
                            console.log(`Updating message for order ${orderId}, action ${action}`);

                            let businessName = 'Negocio';
                            if (orderData.businessId) {
                                const businessDoc = await admin.firestore().collection('businesses').doc(orderData.businessId).get();
                                if (businessDoc.exists) {
                                    businessName = businessDoc.data().name || businessName;
                                }
                            }

                            let newText = "";
                            let replyMarkup = undefined;
                            let linkPreviewOptions = { is_disabled: true };

                            if (action === 'delivered') {
                                // ... Lógica existente para delivered ...
                                const customerName = orderData.customer?.name || 'Cliente';
                                const references = orderData.delivery?.references || 'Sin referencias';
                                const { subtotal, deliveryCost, creditUsed, effectiveTotal: total } = getOrderFinancials(orderData);
                                const paymentMethod = orderData.payment?.method || 'cash';

                                newText = `<b>${businessName}</b> · ${customerName}\n`;
                                newText += `${references}\n\n`;
                                newText += `Pedido: $${subtotal.toFixed(2)}\n`;
                                newText += `Envío: $${deliveryCost.toFixed(2)}\n`;
                                if (creditUsed > 0) {
                                    newText += `🎁 Crédito aplicado: -$${creditUsed.toFixed(2)}\n`;
                                }

                                if (paymentMethod === 'cash') {
                                    newText += `💵 Efectivo: $${total.toFixed(2)}`;
                                } else if (paymentMethod === 'mixed') {
                                    const cash = orderData.payment?.cashAmount || 0;
                                    const transfer = orderData.payment?.transferAmount || 0;
                                    newText += `💵 Efectivo: $${cash.toFixed(2)}\n`;
                                    newText += `🏦 Transferencia: $${transfer.toFixed(2)}`;
                                } else {
                                    newText += `🏦 Transferencia`;
                                }
                                newText += `\n\n🎉 <b>Entregado</b>`;

                            } else if (action !== 'discard') {
                                // Mapear acción a template key
                                let templateKey = 'delivery_accepted';
                                if (action === 'on_way') templateKey = 'delivery_on_way';

                                const { text: formattedText, mapsLink, locationImageLink } = await formatTelegramMessage({ ...orderData, id: orderId }, businessName, templateKey);
                                newText = formattedText + `\n\n${statusLabel}`;

                                replyMarkup = { inline_keyboard: [] };
                                const onWayToken = Buffer.from(`${orderId}|on_way`).toString('base64');
                                const deliveredToken = Buffer.from(`${orderId}|delivered`).toString('base64');

                                console.log('[Telegram Debug] Action:', action);

                                if (action === 'confirm') {
                                    replyMarkup.inline_keyboard.push([
                                        { text: "🛵 En camino", callback_data: `order_on_way|${onWayToken}` },
                                        { text: "✅ Entregada", callback_data: `order_delivered|${deliveredToken}` }
                                    ]);
                                } else if (action === 'on_way') {
                                    replyMarkup.inline_keyboard.push([
                                        { text: "✅ Entregada", callback_data: `order_delivered|${deliveredToken}` }
                                    ]);
                                }

                                console.log('[Telegram Debug] Generated ReplyMarkup:', JSON.stringify(replyMarkup));

                                linkPreviewOptions = { is_disabled: true };

                                if (locationImageLink) {
                                    linkPreviewOptions = {
                                        url: locationImageLink,
                                        prefer_large_media: true,
                                        show_above_text: true
                                    };
                                } else if (mapsLink) {
                                    linkPreviewOptions = {
                                        url: mapsLink,
                                        prefer_large_media: true,
                                        show_above_text: true
                                    };
                                }
                            } else {
                                const customerName = orderData.customer?.name || 'Cliente';
                                newText = `<b>${businessName}</b> · ${customerName}\n\nx Descartado`;
                            }

                            // Editar mensaje
                            const editUrl = `https://api.telegram.org/bot${DELIVERY_BOT_TOKEN}/editMessageText`;
                            try {
                                const payload = {
                                    chat_id: chatId,
                                    message_id: messageId,
                                    text: newText,
                                    parse_mode: 'HTML',
                                    reply_markup: replyMarkup,
                                    link_preview_options: linkPreviewOptions
                                };
                                console.log('[Telegram Debug] Sending Edit Payload:', JSON.stringify(payload));

                                await axios.post(editUrl, payload);
                            } catch (editError) {
                                console.error('[Telegram Debug] Error editing message:', editError.response?.data || editError.message);
                            }
                        }
                    } catch (fetchError) {
                        console.error('Error fetching data/updating message:', fetchError);
                    }
                }

            } catch (error) {
                console.error('Error in callback processing:', error);
                answerText = "Error procesando solicitud";
            } finally {
                // SIEMPRE responder al callback
                try {
                    await axios.post(answerUrl, {
                        callback_query_id: callbackQuery.id,
                        text: answerText
                    });
                } catch (e) {
                    console.error('Error sending answerCallbackQuery:', e.message);
                }
            }
        }

        res.status(200).send('OK');
    } catch (error) {
        console.error('❌ Error en handleDeliveryWebhook:', error);
        res.status(200).send('OK');
    }
}

/**
 * Webhook para el bot de CLIENTE
 */
async function handleCustomerWebhook(req, res) {
    try {
        console.log('🚀 [TELEGRAM CUSTOMER WEBHOOK TRIGGERED]');
        console.log('📦 Headers:', JSON.stringify(req.headers));
        console.log(' Body:', JSON.stringify(req.body));

        const update = req.body;

        if (update.message && update.message.text) {
            const text = update.message.text;
            const chatId = update.message.chat.id;
            console.log(`💬 Message received: "${text}" from ${chatId}`);

            if (text.startsWith('/start')) {
                const param = text.split(' ')[1]; // order_ORDERID
                console.log(`⚙️ Start param: "${param}"`);

                if (param && param.startsWith('order_')) {
                    const orderId = param.replace('order_', '');
                    try {
                        console.log(`🔍 Intentando vincular orden ${orderId} con chat ${chatId}`);
                        const orderDoc = await admin.firestore().collection('orders').doc(orderId).get();

                        if (orderDoc.exists) {
                            console.log(`✅ Orden encontrada: ${orderId}. Actualizando...`);

                            const orderData = orderDoc.data();

                            let clientId = orderData.customer?.id || orderData.clientId;

                            // FALLBACK: Si no hay ID, buscar por teléfono
                            if (!clientId && orderData.customer?.phone) {
                                console.log(`🔍 Buscando cliente por teléfono: ${orderData.customer.phone}`);
                                try {
                                    const clientsSnapshot = await admin.firestore().collection('clients')
                                        .where('celular', '==', orderData.customer.phone)
                                        .limit(1)
                                        .get();

                                    if (!clientsSnapshot.empty) {
                                        clientId = clientsSnapshot.docs[0].id;
                                        console.log(`✅ Cliente encontrado por teléfono: ${clientId}`);
                                    }
                                } catch (err) {
                                    console.error('Error buscando cliente por teléfono:', err);
                                }
                            }

                            // 1. Guardar en la ORDEN (para referencia rápida)
                            const orderUpdate = {
                                customer: {
                                    ...orderData.customer,
                                    telegramChatId: chatId.toString()
                                }
                            };

                            // Si encontramos el ID recién ahora, lo guardamos también en la orden para futuro
                            if (clientId && !orderData.customer?.id) {
                                orderUpdate.customer.id = clientId;
                            }

                            await admin.firestore().collection('orders').doc(orderId).update(orderUpdate);

                            // 2. Guardar en el CLIENTE (para persistencia)
                            if (clientId) {
                                console.log(`👤 Vinculando cliente ${clientId} con Telegram ${chatId}`);
                                await admin.firestore().collection('clients').doc(clientId).set({
                                    telegramChatId: chatId.toString(),
                                    lastTelegramLinkDate: admin.firestore.FieldValue.serverTimestamp()
                                }, { merge: true });
                            } else {
                                console.warn(`⚠️ Orden ${orderId} no tiene clientId ni se encontró por teléfono. Solo se vinculó la orden.`);
                            }

                            await sendCustomerTelegramMessage(chatId, "¡Hola! 👋 Soy tu asistente de Fuddi. Te avisaré por aquí las novedades de este y tus próximos pedidos!");
                        } else {
                            console.warn(`❌ Orden ${orderId} no encontrada en Firestore`);
                            await sendCustomerTelegramMessage(chatId, "❌ No encontramos el pedido. Verifica el enlace o contacta a soporte.");
                        }
                    } catch (error) {
                        console.error('Error vinculando cliente:', error);
                        await sendCustomerTelegramMessage(chatId, "❌ Hubo un error al activar las notificaciones.");
                    }
                } else {
                    await sendCustomerTelegramMessage(chatId, "¡Hola! Para recibir notificaciones de tu pedido, usa el botón 'Avísame por Telegram' en la página de seguimiento de tu orden.");
                }
            }
        }

        res.status(200).send('OK');
    } catch (error) {
        console.error('❌ Error en handleCustomerWebhook:', error);
        res.status(200).send('OK');
    }
}

async function sendCustomerTelegramNotification(orderData, orderId) {
    // VALIDAR TOKEN ANTES DE CONTINUAR
    if (!CUSTOMER_BOT_TOKEN) {
        console.error(`❌ [Telegram] CUSTOMER_BOT_TOKEN no está configurado. No se pueden enviar notificaciones a clientes.`);
        return;
    }

    let chatId = orderData.customer?.telegramChatId;

    // Si no está en la orden, buscar en el perfil del cliente por ID o teléfono
    if (!chatId) {
        let clientId = orderData.customer?.id || orderData.clientId;

        // Si no hay clientId pero hay teléfono, buscar por teléfono
        if (!clientId && orderData.customer?.phone) {
            try {
                console.log(`🔍 Buscando cliente por teléfono: ${orderData.customer.phone}`);
                const clientsSnapshot = await admin.firestore().collection('clients')
                    .where('celular', '==', orderData.customer.phone)
                    .limit(1)
                    .get();

                if (!clientsSnapshot.empty) {
                    clientId = clientsSnapshot.docs[0].id;
                    console.log(`✅ Cliente encontrado por teléfono: ${clientId}`);
                }
            } catch (err) {
                console.error('❌ Error buscando cliente por teléfono:', err);
            }
        }

        // Ahora intentar obtener el telegramChatId si tenemos clientId
        if (clientId) {
            try {
                const clientDoc = await admin.firestore().collection('clients').doc(clientId).get();
                if (clientDoc.exists && clientDoc.data().telegramChatId) {
                    chatId = clientDoc.data().telegramChatId;
                    console.log(`📱 ChatID recuperado del perfil de cliente ${clientId}: ${chatId}`);
                }
            } catch (error) {
                console.error('❌ Error fetching client telegram info:', error);
            }
        }
    }

    if (!chatId) {
        console.warn(`⚠️ [Telegram] No se encontró chatId para orden ${orderId}, no se enviará notificación`);
        return;
    }

    console.log(`📢 [Telegram] Enviando notificación de orden a cliente con chatId: ${chatId}`);

    let businessName = orderData.businessName;

    // Si no tenemos el nombre del negocio, intentar obtenerlo de Firestore
    if (!businessName && orderData.businessId) {
        try {
            const businessDoc = await admin.firestore().collection('businesses').doc(orderData.businessId).get();
            if (businessDoc.exists) {
                businessName = businessDoc.data().name;
            }
        } catch (error) {
            console.error('❌ Error fetching business name for notification:', error);
        }
    }

    if (!businessName) {
        businessName = 'Tu pedido';
    }

    const status = orderData.status;
    let message = '';

    // ─── Try template from Firestore ───
    try {
        const templates = await getTemplatesFromFirestore();
        const templateKey = `customer_${status}`;
        const template = templates[templateKey];
        if (template) {
            const variables = buildTemplateVariables(orderData, businessName);
            const rendered = renderTemplate(template, variables);
            if (rendered) {
                message = rendered;
            }
        }
    } catch (err) {
        console.log('⚠️ Customer template lookup failed, using hardcoded:', err.message);
    }

    // ─── Fallback: hardcoded messages ───
    if (!message) {
        if (status === 'confirmed') {
            message = `✅ <b>¡Pedido Confirmado!</b>\n\nEl negocio <b>${businessName}</b> ha aceptado tu pedido y comenzará a prepararlo pronto.`;
        } else if (status === 'preparing') {
            message = `👨‍🍳 <b>¡Manos a la obra!</b>\n\nEstán preparando tu pedido en <b>${businessName}</b>.`;
        } else if (status === 'ready') {
            message = `🎉 <b>¡Tu pedido está listo!</b>\n\nPronto será entregado o ya puedes pasar a retirarlo.`;
        } else if (status === 'on_way') {
            if (orderData.delivery?.assignedDelivery) {
                message = `🚴 <b>¡Tu pedido va en camino!</b>\n\nEl repartidor ya tiene tu orden y se dirige a tu ubicación.`;
            } else {
                message = `🚴 <b>¡Tu pedido va en camino!</b>`;
            }
        } else if (status === 'delivered') {
            message = `🎊 <b>¡Pedido Entregado!</b>\n\nGracias por comprar en <b>${businessName}</b>. ¡Buen provecho!`;
        } else if (status === 'cancelled') {
            message = `❌ <b>Pedido Cancelado</b>\n\nLo sentimos, tu pedido ha sido cancelado.`;
        }
    }

    if (message) {
        const result = await sendCustomerTelegramMessage(chatId, message);
        if (result && result.ok && result.result) {
            console.log(`✅ Notificación (Customer Bot) enviada a: ${chatId} para orden ${orderId}`);
        } else if (result) {
            console.error(`❌ [Telegram] Error en respuesta para cliente ${chatId}:`, {
                ok: result.ok,
                errorCode: result.error_code,
                description: result.description
            });
        } else {
            console.error(`❌ [Telegram] Fallo al enviar notificación a cliente ${chatId}`);
        }
    } else {
        console.warn(`⚠️ [Telegram] No se pudo construir mensaje para cliente en orden ${orderId}`);
    }
}

async function sendDeliveryTelegramNotification(deliveryData, orderData, orderId, businessName) {
    if (!deliveryData) {
        console.warn(`⚠️ [Telegram] No hay datos de delivery para orden ${orderId}`);
        return;
    }

    if (!deliveryData.telegramChatId) {
        console.warn(`⚠️ [Telegram] Delivery sin telegramChatId. ID: ${deliveryData.id}`);
        return;
    }

    // VALIDAR TOKEN ANTES DE CONTINUAR
    if (!DELIVERY_BOT_TOKEN) {
        console.error(`❌ [Telegram] DELIVERY_BOT_TOKEN no está configurado. No se pueden enviar notificaciones a delivery.`);
        return;
    }

    console.log(`📢 [Telegram] Enviando notificación de orden a delivery ${deliveryData.id}`);

    const { text: telegramText, mapsLink, locationImageLink } = await formatTelegramMessage({ ...orderData, id: orderId }, businessName, 'delivery_assigned');

    // Botones de acción
    const confirmToken = Buffer.from(`${orderId}|confirm`).toString('base64');
    const discardToken = Buffer.from(`${orderId}|discard`).toString('base64');

    const appUrl = await getAppUrl();
    const cleanAppUrl = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;

    const replyMarkup = {
        inline_keyboard: [
            [
                { text: "✅ Aceptar", callback_data: `order_confirm|${confirmToken}` },
                { text: "❌ Descartar", callback_data: `order_discard|${discardToken}` }
            ],
            [
                { text: "Más detalles", web_app: { url: `${cleanAppUrl}/tma/delivery?orderId=${orderId}` } }
            ]
        ]
    };

    let linkPreviewOptions = null;
    if (locationImageLink) {
        linkPreviewOptions = {
            url: locationImageLink,
            prefer_large_media: true,
            show_above_text: true
        };
    } else if (mapsLink) {
        linkPreviewOptions = {
            url: mapsLink,
            prefer_large_media: true,
            show_above_text: true
        };
    }

    const result = await sendDeliveryTelegramMessage(deliveryData.telegramChatId, telegramText, replyMarkup, linkPreviewOptions);

    if (result && result.ok && result.result) {
        console.log(`✅ Notificación de Telegram (Delivery Bot) enviada a: ${deliveryData.telegramChatId}`);
        // Guardar referencia al mensaje para poder editarlo si la orden cambia
        try {
            await admin.firestore().collection('orders').doc(orderId).update({
                telegramDeliveryMessage: {
                    chatId: deliveryData.telegramChatId.toString(),
                    messageId: result.result.message_id
                }
            });
        } catch (saveErr) {
            console.error(`❌ [Telegram] Error guardando referencia de mensaje delivery:`, saveErr);
        }
    } else if (result) {
        console.error(`❌ [Telegram] Error en respuesta para delivery ${deliveryData.id}:`, {
            ok: result.ok,
            errorCode: result.error_code,
            description: result.description
        });
    } else {
        console.error(`❌ [Telegram] Fallo al enviar notificación a delivery ${deliveryData.id}`);
    }
}

/**
 * Actualizar el mensaje de Telegram del delivery cuando cambia la orden
 */
async function updateDeliveryTelegramMessage(orderData, orderId) {
    try {
        console.log(`🔄 [updateDeliveryTelegramMessage] Iniciando actualización para orden ${orderId}`);

        const deliveryMsg = orderData.telegramDeliveryMessage;
        if (!deliveryMsg || !deliveryMsg.chatId || !deliveryMsg.messageId) {
            console.warn(`⚠️ [updateDeliveryTelegramMessage] No hay referencia de mensaje de delivery para orden ${orderId}`);
            return;
        }

        if (!DELIVERY_BOT_TOKEN) {
            console.error(`❌ [updateDeliveryTelegramMessage] DELIVERY_BOT_TOKEN no configurado`);
            return;
        }

        // Obtener nombre del negocio
        let businessName = orderData.businessName || 'Negocio';
        if (!orderData.businessName && orderData.businessId) {
            try {
                const businessDoc = await admin.firestore().collection('businesses').doc(orderData.businessId).get();
                if (businessDoc.exists) businessName = businessDoc.data().name || businessName;
            } catch (e) {
                console.error('Error obteniendo nombre de negocio:', e);
            }
        }

        const isAccepted = orderData.delivery?.acceptanceStatus === 'accepted';
        let templateKey = isAccepted ? 'delivery_accepted' : 'delivery_assigned';
        let statusLabel = '';
        let replyMarkup = null;

        if (!isAccepted) {
            templateKey = 'delivery_assigned';
            statusLabel = '⏳ <b>Esperando confirmación</b>';

            const confirmToken = Buffer.from(`${orderId}|confirm`).toString('base64');
            const discardToken = Buffer.from(`${orderId}|discard`).toString('base64');
            replyMarkup = {
                inline_keyboard: [
                    [
                        { text: "✅ Aceptar", callback_data: `order_confirm|${confirmToken}` },
                        { text: "❌ Descartar", callback_data: `order_discard|${discardToken}` }
                    ]
                ]
            };
        } else {
            const status = orderData.status;
            const onWayToken = Buffer.from(`${orderId}|on_way`).toString('base64');
            const deliveredToken = Buffer.from(`${orderId}|delivered`).toString('base64');

            if (status === 'on_way') {
                templateKey = 'delivery_on_way';
                statusLabel = '🛵 <b>En camino</b>';
                replyMarkup = {
                    inline_keyboard: [
                        [
                            { text: "✅ Entregada", callback_data: `order_delivered|${deliveredToken}` }
                        ]
                    ]
                };
            } else if (status === 'delivered') {
                statusLabel = '🏁 <b>Entregado</b>';
                replyMarkup = null;
            } else {
                templateKey = 'delivery_accepted';
                statusLabel = '✅ <b>Aceptado</b>';
                replyMarkup = {
                    inline_keyboard: [
                        [
                            { text: "🛵 En camino", callback_data: `order_on_way|${onWayToken}` },
                            { text: "✅ Entregada", callback_data: `order_delivered|${deliveredToken}` }
                        ]
                    ]
                };
            }
        }

        // Construir el nuevo texto del mensaje usando la plantilla adecuada
        const { text: formattedText, mapsLink, locationImageLink } = await formatTelegramMessage(
            { ...orderData, id: orderId }, businessName, templateKey
        );

        let newText = formattedText;
        if (statusLabel) {
            newText += `\n\n${statusLabel}`;
        }
        newText += `\n\n⚠️ <i>Datos del pedido actualizados</i>`;

        // Link preview
        let linkPreviewOptions = { is_disabled: true };
        if (locationImageLink) {
            linkPreviewOptions = { url: locationImageLink, prefer_large_media: true, show_above_text: true };
        } else if (mapsLink) {
            linkPreviewOptions = { url: mapsLink, prefer_large_media: true, show_above_text: true };
        }

        const editUrl = `https://api.telegram.org/bot${DELIVERY_BOT_TOKEN}/editMessageText`;
        try {
            const payload = {
                chat_id: deliveryMsg.chatId,
                message_id: deliveryMsg.messageId,
                text: newText,
                parse_mode: 'HTML',
                reply_markup: replyMarkup,
                link_preview_options: linkPreviewOptions
            };
            const response = await axios.post(editUrl, payload);
            if (response.data?.ok) {
                console.log(`✅ [updateDeliveryTelegramMessage] Mensaje delivery actualizado para orden ${orderId}`);
            } else {
                console.error(`❌ [updateDeliveryTelegramMessage] Telegram rechazó la edición:`, response.data);
            }
        } catch (editError) {
            const errorDesc = editError.response?.data?.description || '';
            // Si el texto es idéntico al anterior, Telegram retorna error "message is not modified" — no es un error real
            if (errorDesc.includes('message is not modified')) {
                console.log(`ℹ️ [updateDeliveryTelegramMessage] Mensaje sin cambios para orden ${orderId}, no se modificó.`);
                return;
            }
            // Reintentar sin HTML si hay error de parseo
            if (editError.response?.status === 400 && errorDesc.includes("can't parse entities")) {
                console.warn(`⚠️ [updateDeliveryTelegramMessage] HTML malformado. Reintentando sin parse_mode...`);
                try {
                    await axios.post(editUrl, {
                        chat_id: deliveryMsg.chatId,
                        message_id: deliveryMsg.messageId,
                        text: newText.replace(/<[^>]+>/g, ''),
                        reply_markup: replyMarkup,
                        link_preview_options: { is_disabled: true }
                    });
                    console.log(`✅ [updateDeliveryTelegramMessage] Fallback sin HTML exitoso.`);
                } catch (retryErr) {
                    console.error(`❌ [updateDeliveryTelegramMessage] Fallback también falló:`, retryErr.message);
                }
                return;
            }
            console.error(`❌ [updateDeliveryTelegramMessage] Error editando mensaje:`, editError.response?.data || editError.message);
        }
    } catch (error) {
        console.error(`❌ Error en updateDeliveryTelegramMessage para orden ${orderId}:`, error);
    }
}

/**
 * Actualizar el mensaje de Telegram de un delivery anterior indicando que el pedido fue reasignado
 */
async function updateReassignedDeliveryTelegramMessage(deliveryMsg, businessName) {
    try {
        if (!deliveryMsg || !deliveryMsg.chatId || !deliveryMsg.messageId) {
            console.warn(`⚠️ [updateReassignedDeliveryTelegramMessage] No hay chatId/messageId válido`);
            return;
        }

        if (!DELIVERY_BOT_TOKEN) {
            console.error(`❌ [updateReassignedDeliveryTelegramMessage] DELIVERY_BOT_TOKEN no configurado`);
            return;
        }

        const editUrl = `https://api.telegram.org/bot${DELIVERY_BOT_TOKEN}/editMessageText`;
        const newText = `🛵 <b>[${businessName}]</b>\n⚠️ Este pedido fue reasignado.`;

        console.log(`📤 [updateReassignedDeliveryTelegramMessage] Editando mensaje en chat ${deliveryMsg.chatId}, messageId ${deliveryMsg.messageId} (reasignado)`);

        await axios.post(editUrl, {
            chat_id: deliveryMsg.chatId,
            message_id: deliveryMsg.messageId,
            text: newText,
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [] },
            link_preview_options: { is_disabled: true }
        });
        
        console.log(`✅ [updateReassignedDeliveryTelegramMessage] Mensaje de delivery anterior actualizado a "reasignado".`);
    } catch (error) {
        const errorDesc = error.response?.data?.description || '';
        if (errorDesc.includes('message is not modified')) {
            console.log(`ℹ️ [updateReassignedDeliveryTelegramMessage] El mensaje ya estaba actualizado.`);
            return;
        }
        console.error(`❌ [updateReassignedDeliveryTelegramMessage] Error editando mensaje de delivery anterior:`, error.response?.data || error.message);
    }
}

/**
 * Actualizar el mensaje de Telegram del delivery indicando que la orden fue cancelada
 */
async function updateCancelledDeliveryTelegramMessage(deliveryMsg, businessName) {
    try {
        if (!deliveryMsg || !deliveryMsg.chatId || !deliveryMsg.messageId) {
            console.warn(`⚠️ [updateCancelledDeliveryTelegramMessage] No hay chatId/messageId válido`);
            return;
        }

        if (!DELIVERY_BOT_TOKEN) {
            console.error(`❌ [updateCancelledDeliveryTelegramMessage] DELIVERY_BOT_TOKEN no configurado`);
            return;
        }

        const editUrl = `https://api.telegram.org/bot${DELIVERY_BOT_TOKEN}/editMessageText`;
        const newText = `🛵 <b>[${businessName}]</b>\n❌ La orden ha sido cancelada.`;

        console.log(`📤 [updateCancelledDeliveryTelegramMessage] Editando mensaje en chat ${deliveryMsg.chatId}, messageId ${deliveryMsg.messageId} (cancelada)`);

        await axios.post(editUrl, {
            chat_id: deliveryMsg.chatId,
            message_id: deliveryMsg.messageId,
            text: newText,
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [] },
            link_preview_options: { is_disabled: true }
        });
        
        console.log(`✅ [updateCancelledDeliveryTelegramMessage] Mensaje de delivery actualizado a "cancelado".`);
    } catch (error) {
        const errorDesc = error.response?.data?.description || '';
        if (errorDesc.includes('message is not modified')) {
            console.log(`ℹ️ [updateCancelledDeliveryTelegramMessage] El mensaje ya estaba actualizado.`);
            return;
        }
        console.error(`❌ [updateCancelledDeliveryTelegramMessage] Error editando mensaje de delivery:`, error.response?.data || error.message);
    }
}

/**
 * Enviar notificación de Telegram a la tienda cuando se crea una orden
 */
/**
 * Notificar a la tienda sobre un pedido (Nuevo, Recordatorio, etc.)
 */
async function sendBusinessTelegramNotification(businessData, orderData, orderId, templateKey = 'store_new_order') {
    console.log(`🔍 [sendBusinessTelegramNotification] Iniciando para orden ${orderId} con template ${templateKey}`);

    if (!businessData) {
        console.warn(`⚠️ [Telegram] No se encontró datos del negocio para orden ${orderId}`);
        return;
    }

    console.log(`📋 [sendBusinessTelegramNotification] businessData.id: ${businessData.id}, name: ${businessData.name}`);

    // Obtener IDs de chat (nuevos y antiguos para migración)
    let chatIds = businessData.telegramChatIds || [];
    console.log(`📝 [sendBusinessTelegramNotification] telegramChatIds array: ${JSON.stringify(chatIds)}`);

    // Si existe el ID antiguo y no está en la lista nueva, incluirlo
    if (businessData.telegramChatId && !chatIds.includes(businessData.telegramChatId)) {
        chatIds = [...chatIds, businessData.telegramChatId];
        console.log(`📝 [sendBusinessTelegramNotification] Se agregó telegramChatId antiguo: ${businessData.telegramChatId}`);
    }

    if (chatIds.length === 0) {
        console.warn(`⚠️ [Telegram] Negocio ${businessData.id} no tiene telegramChatIds configurados. No se puede notificar.`);
        return;
    }

    console.log(`📢 [Telegram] Enviando notificación de orden a negocio. ChatIDs: ${chatIds.join(', ')}`);

    // VALIDAR TOKEN ANTES DE CONTINUAR
    if (!STORE_BOT_TOKEN) {
        console.error(`❌ [Telegram] STORE_BOT_TOKEN no está configurado. No se pueden enviar notificaciones de tienda.`);
        console.error(`❌ STORE_BOT_TOKEN valor: "${STORE_BOT_TOKEN}"`);
        return;
    }

    const appUrl = await getAppUrl();
    const cleanAppUrl = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;

    const businessName = businessData.name || (
        templateKey === 'admin_to_store'
            ? 'Negocio'
            : await resolveBusinessName(orderData, 'Tienda')
    );
    const { text: telegramText } = await formatTelegramMessage({ ...orderData, id: orderId }, businessName, templateKey, businessData);
    const linkPreviewOptions = { is_disabled: true };
    const whatsappText = await buildWhatsAppClipboardTextForOrder(orderData, businessData);
    const waUrl = whatsappText ? `https://api.whatsapp.com/send?text=${encodeURIComponent(whatsappText)}` : '';
    const waRow = waUrl ? [{ text: "📲 Enviar por WhatsApp", url: waUrl }] : [];

    // Botones de acción para la tienda
    const confirmToken = Buffer.from(`${orderId}|biz_confirm`).toString('base64');
    const discardToken = Buffer.from(`${orderId}|biz_discard`).toString('base64');
    const preparingToken = Buffer.from(`${orderId}|store_preparing`).toString('base64');

    // Configuración de botones según el template
    let replyMarkup = null;
    if (templateKey === 'store_reminder') {
        // Recordatorio: botón de preparando, whatsapp y mini app
        replyMarkup = {
            inline_keyboard: [
                [
                    { text: "👨‍🍳 Preparando", callback_data: `store_preparing|${preparingToken}` }
                ],
                ...(waRow.length > 0 ? [waRow] : []),
                [
                    { text: "Más detalles", web_app: { url: `${cleanAppUrl}/tma?orderId=${orderId}` } }
                ]
            ]
        };
    } else {
        // Notificación inicial de nuevo pedido: solo botones de aceptar/descartar y mini app
        replyMarkup = {
            inline_keyboard: [
                [
                    { text: "✅ Aceptar Pedido", callback_data: `biz_confirm|${confirmToken}` },
                    { text: "❌ Descartar", callback_data: `biz_discard|${discardToken}` }
                ],
                [
                    { text: "Más detalles", web_app: { url: `${cleanAppUrl}/tma?orderId=${orderId}` } }
                ]
            ]
        };
    }

    const sentMessages = [];

    // Enviar a todos los IDs registrados y capturar Message IDs
    for (const chatId of chatIds) {
        console.log(`📤 [Telegram] Enviando a chatId: ${chatId} (tipo: ${typeof chatId})`);
        try {
            const result = await sendStoreTelegramMessage(chatId, telegramText, replyMarkup, linkPreviewOptions);
            console.log(`📥 [Telegram] Respuesta de sendStoreTelegramMessage: ${JSON.stringify(result).substring(0, 100)}...`);

            if (!result) {
                console.error(`❌ [Telegram] No hay respuesta de Telegram para chat ${chatId}. El servidor retornó null.`);
                continue;
            }
            if (result.ok === true && result.result) {
                sentMessages.push({
                    chatId: chatId.toString(),
                    messageId: result.result.message_id
                });
                console.log(`✅ Notificación (Store Bot) enviada a chat ${chatId} (ID: ${result.result.message_id})`);
            } else {
                console.error(`❌ [Telegram] Error en respuesta para chat ${chatId}:`, {
                    ok: result.ok,
                    result: !!result.result,
                    errorCode: result.error_code,
                    description: result.description
                });
            }
        } catch (err) {
            console.error(`❌ [Telegram] Excepción enviando a chat ${chatId}:`, {
                message: err.message,
                code: err.code,
                type: err.constructor?.name,
                fullError: err
            });
        }
    }

    // Guardar los IDs de los mensajes en el pedido para actualización sincronizada
    if (sentMessages.length > 0) {
        try {
            const isReminder = templateKey === 'store_reminder';
            const fieldToUpdate = isReminder ? 'telegramBusinessReminderMessages' : 'telegramBusinessMessages';

            await admin.firestore().collection('orders').doc(orderId).update({
                [fieldToUpdate]: sentMessages
            });
            console.log(`📝 Mensajes de negocio (${fieldToUpdate}) vinculados al pedido ${orderId}. Total: ${sentMessages.length}`);
            console.log(`📝 Detalles de mensajes guardados: ${JSON.stringify(sentMessages)}`);
        } catch (err) {
            console.error(`❌ Error guardando mensajes de negocio en Firestore:`, err);
        }
    } else {
        console.warn(`⚠️ [Telegram] No se pudo enviar mensaje a ningún chat del negocio para orden ${orderId}`);
    }
}

/**
 * Enviar un recordatorio de pedido programado a la tienda
 */
async function sendBusinessReminderNotification(businessData, orderData, orderId) {
    return sendBusinessTelegramNotification(businessData, orderData, orderId, 'store_reminder');
}

/**
 * Eliminar el mensaje de recordatorio de Telegram de la tienda cuando la orden ha sido entregada
 */
async function deleteBusinessReminderTelegramMessages(orderData, orderId) {
    try {
        console.log(`🗑️ [deleteBusinessReminderTelegramMessages] Verificando mensajes de recordatorio para orden ${orderId}`);

        let reminderMessages = orderData?.telegramBusinessReminderMessages;
        if ((!reminderMessages || !Array.isArray(reminderMessages) || reminderMessages.length === 0) && orderId) {
            const freshDoc = await admin.firestore().collection('orders').doc(orderId).get();
            if (freshDoc.exists) {
                const freshData = freshDoc.data();
                reminderMessages = freshData.telegramBusinessReminderMessages || freshData.telegramReminderMessages;
            }
        }

        if (!Array.isArray(reminderMessages) || reminderMessages.length === 0) {
            console.log(`ℹ️ [deleteBusinessReminderTelegramMessages] No hay recordatorios de tienda para borrar en orden ${orderId}`);
            return;
        }

        console.log(`🗑️ [deleteBusinessReminderTelegramMessages] Borrando ${reminderMessages.length} mensaje(s) de recordatorio para orden ${orderId}`);

        const results = await Promise.allSettled(
            reminderMessages.map(msg => {
                if (msg && msg.chatId && msg.messageId) {
                    return deleteStoreTelegramMessage(msg.chatId, msg.messageId);
                }
                return Promise.resolve(false);
            })
        );

        console.log(`📊 [deleteBusinessReminderTelegramMessages] Resultados eliminación:`, results.map(r => r.status));

        // Limpiar el campo en Firestore para no reintentar y registrar la eliminación
        await admin.firestore().collection('orders').doc(orderId).update({
            telegramBusinessReminderMessages: admin.firestore.FieldValue.delete(),
            telegramReminderMessages: admin.firestore.FieldValue.delete(),
            reminderMessageDeleted: true,
            reminderMessageDeletedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        console.log(`✅ [deleteBusinessReminderTelegramMessages] Mensajes de recordatorio eliminados y orden actualizada en Firestore para orden ${orderId}`);
    } catch (err) {
        console.error(`❌ [deleteBusinessReminderTelegramMessages] Error borrando recordatorios para orden ${orderId}:`, err);
    }
}

/**
 * Enviar un mensaje de broadcast a todos los clientes con Telegram vinculado
 * @param {string} message - Mensaje a enviar (puede incluir HTML)
 * @returns {Promise<Object>} Estadísticas de envío {total, successful, failed, errors}
 */
async function sendBroadcastToCustomers(message, button = null) {
    // VALIDAR TOKEN ANTES DE CONTINUAR
    if (!CUSTOMER_BOT_TOKEN) {
        console.error(`❌ [Telegram Broadcast] CUSTOMER_BOT_TOKEN no está configurado.`);
        return {
            success: false,
            error: 'CUSTOMER_BOT_TOKEN no configurado',
            total: 0,
            successful: 0,
            failed: 0,
            errors: []
        };
    }

    if (!message || message.trim().length === 0) {
        console.error(`❌ [Telegram Broadcast] Mensaje vacío`);
        return {
            success: false,
            error: 'Mensaje vacío',
            total: 0,
            successful: 0,
            failed: 0,
            errors: []
        };
    }

    console.log(`📢 [Telegram Broadcast] Iniciando envío de mensaje a todos los clientes`);
    console.log(`📝 [Telegram Broadcast] Longitud del mensaje: ${message.length} caracteres`);

    try {
        // Obtener todos los clientes con telegramChatId
        const clientsSnapshot = await admin.firestore()
            .collection('clients')
            .where('telegramChatId', '!=', null)
            .get();

        const totalClients = clientsSnapshot.size;
        console.log(`👥 [Telegram Broadcast] Clientes encontrados con Telegram: ${totalClients}`);

        if (totalClients === 0) {
            console.warn(`⚠️ [Telegram Broadcast] No hay clientes con Telegram vinculado`);
            return {
                success: true,
                message: 'Sin clientes con Telegram vinculado',
                total: 0,
                successful: 0,
                failed: 0,
                errors: []
            };
        }

        let successful = 0;
        let failed = 0;
        const errors = [];

        let replyMarkup = null;
        if (button && button.text && button.url) {
            replyMarkup = {
                inline_keyboard: [[
                    {
                        text: button.text,
                        url: button.url
                    }
                ]]
            };
        }

        // Enviar mensaje a cada cliente
        const sendPromises = clientsSnapshot.docs.map(async (doc) => {
            const clientData = doc.data();
            const chatId = clientData.telegramChatId;
            const clientName = clientData.nombres || 'Cliente';

            try {
                console.log(`📤 [Telegram Broadcast] Enviando a ${clientName} (${chatId})`);
                const result = await sendCustomerTelegramMessage(chatId, message, replyMarkup);

                if (result && result.ok && result.result) {
                    successful++;
                    console.log(`✅ [Telegram Broadcast] Mensaje enviado a ${clientName}`);
                    return { success: true, clientId: doc.id, chatId };
                } else {
                    failed++;
                    const errorMsg = `Error en respuesta: ${result?.description || 'Desconocido'}`;
                    errors.push({
                        clientId: doc.id,
                        chatId,
                        clientName,
                        error: errorMsg
                    });
                    console.error(`❌ [Telegram Broadcast] Error enviando a ${clientName}:`, errorMsg);
                    return { success: false, clientId: doc.id, error: errorMsg };
                }
            } catch (error) {
                failed++;
                const errorMsg = error.message || 'Error desconocido';
                errors.push({
                    clientId: doc.id,
                    chatId,
                    clientName,
                    error: errorMsg
                });
                console.error(`❌ [Telegram Broadcast] Excepción enviando a ${clientName}:`, errorMsg);
                return { success: false, clientId: doc.id, error: errorMsg };
            }
        });

        // Ejecutar todos los envíos en paralelo
        const results = await Promise.allSettled(sendPromises);

        // Guardar registro del broadcast en Firestore
        try {
            await admin.firestore().collection('telegramBroadcasts').add({
                message: message,
                button: button || null,
                totalRecipients: totalClients,
                successful: successful,
                failed: failed,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                timestamp: new Date().toISOString(),
                errors: errors.length > 0 ? errors.slice(0, 10) : [] // Guardar los primeros 10 errores
            });
            console.log(`📝 [Telegram Broadcast] Registro guardado en Firestore`);
        } catch (err) {
            console.error(`⚠️ [Telegram Broadcast] Error guardando registro:`, err.message);
        }

        console.log(`📊 [Telegram Broadcast] Resultado final - Exitosos: ${successful}/${totalClients}, Fallidos: ${failed}`);

        return {
            success: true,
            message: `Broadcast completado. ${successful}/${totalClients} mensajes enviados exitosamente.`,
            total: totalClients,
            successful: successful,
            failed: failed,
            errors: errors
        };
    } catch (error) {
        console.error(`❌ [Telegram Broadcast] Error crítico:`, error);
        return {
            success: false,
            error: error.message || 'Error desconocido',
            total: 0,
            successful: 0,
            failed: 0,
            errors: [{ error: error.message }]
        };
    }
}

/**
 * Renderizar plantilla de WhatsApp con variables
 */
function renderWhatsAppTemplate(template, variables) {
    if (!template) return '';
    let result = template;
    
    // Reemplazar variables {{variable}}
    for (const [key, value] of Object.entries(variables)) {
        const regex = new RegExp(`\\{\\{${key}\\}\\}`, 'g');
        result = result.replace(regex, value !== null && value !== undefined ? String(value) : '');
    }
    
    // Limpiar saltos de línea múltiples
    result = result.replace(/\n{3,}/g, '\n\n').trim();
    
    return result;
}

/**
 * Obtener plantilla de WhatsApp desde Firestore
 */
async function getWhatsAppTemplate(key) {
    try {
        const docRef = admin.firestore().collection('whatsAppTemplates').doc(key);
        const docSnap = await docRef.get();
        if (docSnap.exists && docSnap.data().template) {
            return docSnap.data().template;
        }
    } catch (error) {
        console.warn(`⚠️ Error obteniendo plantilla WhatsApp '${key}':`, error.message);
    }
    return WHATSAPP_TEMPLATE_DEFAULTS[key] || '';
}

/**
 * Construir variables para la plantilla de WhatsApp
 */
function buildWhatsAppTemplateVariables(orderData, businessName) {
    // Calcular totales basados en lo que recibe la tienda (basePrice - comisiones si aplica)
    let storeSubtotal = 0;
    let storeTotal = 0;
    
    if (Array.isArray(orderData.items) && orderData.items.length > 0) {
        storeSubtotal = orderData.items.reduce((sum, item) => {
            const itemStoreReceives = item.storeReceives || item.basePrice || 0;
            return sum + (itemStoreReceives * (item.quantity || 1));
        }, 0);
    }
    
    const deliveryCost = orderData.delivery?.deliveryCost !== undefined
        ? orderData.delivery.deliveryCost
        : 0;
    
    storeTotal = storeSubtotal + deliveryCost;
    
    // Mantener compatibilidad con variables existentes
    const total = storeTotal;
    const subtotal = storeSubtotal;
    
    const customerName = orderData.customer?.name || 'Cliente';
    const customerPhone = orderData.customer?.phone || '';
    const address = orderData.delivery?.references || 'Sin dirección';
    const deliveryType = orderData.delivery?.type === 'pickup' ? '🏪 Retiro en tienda' : 'A Domicilio';
    
    // Timing
    let orderType = '⚡ Inmediato';
    if (orderData.timing?.type === 'scheduled') {
        const scheduledTime = orderData.timing.scheduledTime || '';
        orderType = `⏰ ${scheduledTime}`;
    }
    
    // Productos
    let productsList = '';
    if (Array.isArray(orderData.items) && orderData.items.length > 0) {
        const groupedItems = {};
        orderData.items.forEach(item => {
            const productName = item.name || 'Producto';
            if (!groupedItems[productName]) groupedItems[productName] = [];
            groupedItems[productName].push(item);
        });
        
        Object.keys(groupedItems).forEach(productName => {
            const items = groupedItems[productName];
            const qty = items.reduce((sum, item) => sum + (item.quantity || 1), 0);
            if (items[0].variant) {
                productsList += `(${qty}) ${productName} - ${items[0].variant}\n`;
            } else {
                productsList += `(${qty}) ${productName}\n`;
            }
        });
    }
    
    // Forma de pago
    const paymentMethod = orderData.payment?.method || 'No especificado';
    const creditUsed = orderData.creditUsed || 0;
    let paymentDetailsBlock = '';
    const creditLine = creditUsed > 0 ? `🎁 *Crédito aplicado:* -$${creditUsed.toFixed(2)}\n` : '';

    if (creditUsed > 0 && storeTotal <= 0.01) {
        paymentDetailsBlock = `🎁 *Pedido 100% Cubierto con Créditos ($${creditUsed.toFixed(2)})*`;
    } else if (paymentMethod === 'cash') {
        paymentDetailsBlock = `${creditLine}💵 *Cobrar:* $${storeTotal.toFixed(2)}`;
    } else if (paymentMethod === 'transfer') {
        paymentDetailsBlock = `${creditLine}🏦 *Transferencia: $${storeTotal.toFixed(2)}*`;
    } else if (paymentMethod === 'mixed') {
        const cashAmount = orderData.payment?.cashAmount || 0;
        paymentDetailsBlock = `${creditLine}💵 *Efectivo: $${cashAmount.toFixed(2)}*\n🏦 *Transferencia: $${(storeTotal - cashAmount).toFixed(2)}*`;
    } else {
        paymentDetailsBlock = `${creditLine}💵 *Total a cobrar:* $${storeTotal.toFixed(2)}`;
    }
    
    return {
        businessName: businessName || 'Tienda',
        customerName,
        customerPhone,
        references: address,
        orderType,
        productsList: productsList.trim(),
        subtotal: subtotal.toFixed(2),
        deliveryCostLine: deliveryCost > 0 ? `Envío: $${deliveryCost.toFixed(2)}\n` : '',
        total: total.toFixed(2),
        paymentDetailsBlock,
        pickupLine: deliveryType,
        paymentMethod: paymentMethod === 'cash' ? 'Efectivo' : paymentMethod === 'transfer' ? 'Transferencia' : 'Mixto'
    };
}

const WHATSAPP_TEMPLATE_DEFAULTS = {
    delivery_assignment: `*Pedido de {{businessName}}*\n{{businessPhoneLine}}\n\n*Datos del cliente*\nCliente: {{customerName}}\nCelular: {{customerPhone}}\n\n{{deliverySection}}\n*Detalle del pedido*\n{{productsList}}\n\n*Detalles del pago*\nValor del pedido: \${{subtotal}}\n{{deliveryCostLine}}{{paymentDetailsBlock}}`,
    pickup_store_notification: `*Pedido de {{businessName}}*\n{{businessPhoneLine}}\n\n*Datos del cliente*\nCliente: {{customerName}}\nCelular: {{customerPhone}}\n\n*Tipo de entrega*\n{{pickupLine}}\n{{orderType}}\n\n*Detalle del pedido*\n{{productsList}}\n\n*Detalles del pago*\nValor del pedido: \${{subtotal}}\n{{paymentDetailsBlock}}`,
    customer_status: `{{initialMessage}}\n\n*Direccion:*\n{{deliveryInfo}}\n\n*Tipo de entrega:*\n{{orderType}}\n\nDetalle del pedido:\n{{productsList}}\n\nSubtotal: \${{subtotal}}\n{{deliveryCostLine}}{{customerTotalBlock}}Forma de pago: {{paymentMethod}}\n{{orderLinkLine}}`,
    client_to_store: `*Hola {{businessName}}, he realizado un pedido!*\n\n*Nombres:* {{customerName}}\n\n*Detalles de la entrega*\n{{orderType}}\nReferencias: {{references}}\n{{locationLine}}*Detalle del pedido*\n{{productsList}}\n\n*Total* \${{total}}\n*Forma de pago:* {{paymentMethod}}\n{{orderLinkLine}}`,
    admin_to_store: `*Hola {{businessName}}, tienes un pedido por confirmar!*\n\n*Nombres:* {{customerName}}\n\n*Detalles de la entrega*\n{{orderType}}\nReferencias: {{references}}\n{{locationLine}}*Detalle del pedido*\n{{productsList}}\n\n*Total* \${{total}}\n\n¿En qué tiempo estaría listo para recoger?`
};

function normalizePhoneForWhatsApp(phone) {
    if (!phone) return '';
    const cleanPhone = phone.replace(/\D/g, '');
    if (!cleanPhone) return '';
    if (cleanPhone.startsWith('593')) return cleanPhone;
    return `593${cleanPhone.startsWith('0') ? cleanPhone.slice(1) : cleanPhone}`;
}

function buildWhatsAppProductsList(order, includeStorePrice = false) {
    const groupedProducts = {};
    if (!Array.isArray(order.items)) return 'Sin productos';

    order.items.forEach((item) => {
        const productName = item.productName || item.product?.name || item.name || 'Producto';
        const variantName = item.variant || item.variantName || item.name || productName;
        const hasRealVariant = !!(item.variant || item.variantName || (item.productName && variantName !== productName));
        let suffix = '';
        if (includeStorePrice) {
            const storeReceives = item.storeReceives !== undefined ? item.storeReceives : (item.basePrice || 0);
            suffix = ` - $${storeReceives.toFixed(2)}`;
        }
        if (!groupedProducts[productName]) {
            groupedProducts[productName] = { hasRealVariant: false, lines: [] };
        }
        if (hasRealVariant) {
            groupedProducts[productName].hasRealVariant = true;
            groupedProducts[productName].lines.push(`(${item.quantity || 1}) ${variantName}${suffix}`);
        } else {
            groupedProducts[productName].lines.push(`(${item.quantity || 1}) ${productName}${suffix}`);
        }
    });

    const entries = Object.entries(groupedProducts);
    if (entries.length === 0) {
        return 'Sin productos';
    }

    return entries.map(([productName, group]) => {
        if (!group.hasRealVariant) {
            return group.lines.join('\n');
        }
        return `${productName}\n${group.lines.join('\n')}`;
    }).join('\n\n');
}

/**
 * Generar el mensaje formateado de WhatsApp para copiar en el portapapeles
 * (Exactamente el mismo formato de WhatsApp del modal de selección de delivery en el Dashboard)
 */
async function buildWhatsAppClipboardTextForOrder(orderData, businessData) {
    try {
        const customerName = orderData.customer?.name || 'Cliente sin nombre';
        const rawCustomerPhone = orderData.customer?.phone || '';
        const customerPhone = rawCustomerPhone
            ? `+593${rawCustomerPhone.replace(/\D/g, '').replace(/^0/, '')}`
            : 'Sin teléfono';

        const references = orderData.delivery?.references || orderData.delivery?.reference || 'Sin referencia';

        // Location Link
        let locationLink = '';
        if (orderData.delivery?.type === 'delivery') {
            if (orderData.delivery?.latlong) {
                const cleanCoords = orderData.delivery.latlong.replace(/\s+/g, '');
                if (cleanCoords.startsWith('pluscode:')) {
                    const plusCode = cleanCoords.replace('pluscode:', '');
                    locationLink = `https://www.google.com/maps/place/${encodeURIComponent(plusCode)}`;
                } else if (cleanCoords.includes(',')) {
                    locationLink = `https://www.google.com/maps/place/${cleanCoords}`;
                } else {
                    locationLink = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(cleanCoords)}`;
                }
            } else if (orderData.delivery?.mapLocation) {
                locationLink = `https://www.google.com/maps/place/${orderData.delivery.mapLocation.lat},${orderData.delivery.mapLocation.lng}`;
            }
        }
        const locationLine = locationLink ? `Ubicación: ${locationLink}\n\n` : '';

        // Products List
        const productsListStandard = buildWhatsAppProductsList(orderData, false);

        // Totales y cálculos
        const { subtotal: subtotalVal, deliveryCost, creditUsed, effectiveTotal } = getOrderFinancials(orderData);

        // Timing
        const orderType = formatWhatsAppScheduledOrderType(orderData.timing, true);

        // Formas de pago
        const paymentMethodKey = orderData.payment?.method || '';
        let paymentDetailsBlock = '';
        if (paymentMethodKey === 'mixed') {
            const cashAmount = orderData.payment?.cashAmount || 0;
            const transferAmount = orderData.payment?.transferAmount || 0;
            paymentDetailsBlock = `🏦 Transferencia: $${transferAmount.toFixed(2)}\n💵 *Cobrar:* $${cashAmount.toFixed(2)}`;
        } else if (paymentMethodKey === 'cash') {
            paymentDetailsBlock = `💵 *Cobrar:* $${effectiveTotal.toFixed(2)}`;
        } else if (paymentMethodKey === 'transfer') {
            paymentDetailsBlock = '🏦 Transferencia';
        }

        const creditsLine = creditUsed > 0 ? `Créditos: -$${creditUsed.toFixed(2)}\n` : '';

        // Tiempo de recogida estimado
        const pickupInfo = getDynamicPickupTimeInfo(orderData, businessData);
        const pickupTimeLine = pickupInfo?.pickupTimeWhatsApp || '';

        const deliverySection = orderData.delivery?.type === 'delivery'
            ? `*Detalles de la entrega*\n${orderType}\n${pickupTimeLine ? `${pickupTimeLine}\n` : ''}Referencias: ${references}\n${locationLink ? `Ubicación: ${locationLink}\n` : ''}`
            : '';

        const templateKey = orderData.delivery?.type === 'delivery' ? 'delivery_assignment' : 'pickup_store_notification';
        const template = await getWhatsAppTemplate(templateKey);
        const hasCreditsPlaceholder = template.includes('{{creditsLine}}');
        const hasDeliveryCostPlaceholder = template.includes('{{deliveryCostLine}}');
        const baseDeliveryCostLine = orderData.delivery?.type === 'delivery' ? `Envío: $${deliveryCost.toFixed(2)}\n` : '';
        if (!hasCreditsPlaceholder && !hasDeliveryCostPlaceholder && creditsLine) {
            paymentDetailsBlock = `${creditsLine}${paymentDetailsBlock}`;
        }

        const bizPhoneStr = businessData?.phone
            ? `+593${businessData.phone.replace(/\D/g, '').replace(/^0/, '')}`
            : '';

        return renderWhatsAppTemplate(template, {
            businessName: businessData?.name || orderData.businessName || 'Tienda',
            businessPhoneLine: bizPhoneStr ? `${bizPhoneStr}` : '',
            customerName,
            customerPhone,
            deliverySection,
            pickupLine: '🏪 Retiro en tienda',
            pickupTimeLine,
            orderType,
            references,
            locationLine,
            productsList: productsListStandard,
            subtotal: `$${subtotalVal.toFixed(2)}`,
            deliveryCostLine: hasCreditsPlaceholder ? baseDeliveryCostLine : (baseDeliveryCostLine + creditsLine),
            creditsLine: hasCreditsPlaceholder ? creditsLine : '',
            paymentDetailsBlock,
            total: `$${effectiveTotal.toFixed(2)}`
        });
    } catch (err) {
        console.error('Error generando WhatsApp clipboard text:', err);
        return '';
    }
}

async function generateWhatsAppUrlsForOrder(businessData, orderData, orderId) {
    const urls = {
        store: '',
        customer: '',
        delivery: ''
    };

    try {
        const storePhone = businessData.phone || '';
        const customerPhoneRaw = orderData.customer?.phone || '';
        const deliveryId = orderData.delivery?.assignedDelivery || '';

        // 1. Build common variables
        const customerName = orderData.customer?.name || 'Cliente sin nombre';
        const customerPhone = customerPhoneRaw ? `+593${customerPhoneRaw.replace(/\D/g, '').replace(/^0/, '')}` : '';
        const references = orderData.delivery?.references || 'Sin referencia';
        
        // Location Link
        let locationLink = '';
        if (orderData.delivery?.type === 'delivery') {
            if (orderData.delivery?.latlong) {
                const cleanCoords = orderData.delivery.latlong.replace(/\s+/g, '');
                if (cleanCoords.startsWith('pluscode:')) {
                    const plusCode = cleanCoords.replace('pluscode:', '');
                    locationLink = `https://www.google.com/maps/place/${encodeURIComponent(plusCode)}`;
                } else if (cleanCoords.includes(',')) {
                    locationLink = `https://www.google.com/maps/place/${cleanCoords}`;
                } else {
                    locationLink = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(cleanCoords)}`;
                }
            } else if (orderData.delivery?.mapLocation) {
                locationLink = `https://www.google.com/maps/place/${orderData.delivery.mapLocation.lat},${orderData.delivery.mapLocation.lng}`;
            }
        }
        const locationLine = locationLink ? `Ubicación: ${locationLink}\n\n` : '';

        // Products List
        const productsListStandard = buildWhatsAppProductsList(orderData, false);
        const productsListWithPrice = buildWhatsAppProductsList(orderData, true);

        // Cost and Totals
        const { subtotal, deliveryCost, creditUsed, effectiveTotal: totalAmount } = getOrderFinancials(orderData);
        const creditsLine = creditUsed > 0 ? `Créditos: -$${creditUsed.toFixed(2)}\n` : '';

        // Timing
        const orderType = formatWhatsAppScheduledOrderType(orderData.timing, false);

        // Payment details
        const paymentMethodKey = orderData.payment?.method || '';
        let paymentDetailsBlock = '';
        if (paymentMethodKey === 'mixed') {
            const cashAmount = orderData.payment?.cashAmount || 0;
            const transferAmount = orderData.payment?.transferAmount || 0;
            paymentDetailsBlock = `🏦 Transferencia: $${transferAmount.toFixed(2)}\n💵 *Cobrar:* $${cashAmount.toFixed(2)}`;
        } else if (paymentMethodKey === 'cash') {
            paymentDetailsBlock = `💵 *Cobrar:* $${totalAmount.toFixed(2)}`;
        } else if (paymentMethodKey === 'transfer') {
            paymentDetailsBlock = '🏦 Transferencia';
        }
        const paymentMethodName = paymentMethodKey === 'cash' ? 'Efectivo' : paymentMethodKey === 'transfer' ? 'Transferencia' : paymentMethodKey === 'mixed' ? 'Pago Mixto' : 'Sin especificar';

        // 2. Generate Store URL
        if (storePhone) {
            const storeReceives = orderData.items?.reduce((sum, item) => {
                const itemStoreReceives = item.storeReceives !== undefined ? item.storeReceives : (item.basePrice || 0);
                return sum + (itemStoreReceives * (item.quantity || 1));
            }, 0) || orderData.total || 0;
            const commissionAmount = orderData.items?.reduce((sum, item) => {
                const itemCommission = item.commission || 0;
                return sum + (itemCommission * (item.quantity || 1));
            }, 0) || 0;
            const deliveryCostLine = orderData.delivery?.type === 'delivery' ? `Envío: $${(orderData.delivery?.deliveryCost || 0).toFixed(2)}\n` : '';
            const referencesStore = orderData.delivery?.type === 'pickup' ? '🏪 Retira en tienda' : references;

            const isConfirmedOrLater = orderData.status !== 'pending' && orderData.status !== 'borrador';
            let storeMsg = '';

            if (isConfirmedOrLater) {
                const subtotalVal = orderData.subtotal || subtotal || 0;
                const paymentMethod = orderData.payment?.method || 'No especificado';
                let paymentMethodText = 'No especificado';
                if (paymentMethod === 'cash') paymentMethodText = '💵 Efectivo';
                else if (paymentMethod === 'transfer') paymentMethodText = '🏦 Transferencia';
                else if (paymentMethod === 'mixed') paymentMethodText = '💳 Mixto';

                const statusLabel = ({
                    pending: 'Pendiente',
                    confirmed: 'Confirmado',
                    preparing: 'Preparando',
                    ready: 'Listo',
                    on_way: 'En camino',
                    delivered: 'Entregado',
                    cancelled: 'Cancelado',
                    borrador: 'Borrador'
                })[orderData.status] || (orderData.status || 'Confirmado');

                storeMsg = `Tienda: ${businessData.name || 'Tienda'}\n` +
                           `Cliente: ${customerName}\n\n` +
                           `*Detalles del pago*\n` +
                           `Pedido: $${subtotalVal.toFixed(2)}\n` +
                           `Comisión: $${commissionAmount.toFixed(2)}\n` +
                           `Delivery: $${deliveryCost.toFixed(2)}\n\n` +
                           `${paymentMethodText}\n\n` +
                           `${statusLabel}`;
            } else {
                const storeTemplate = await getWhatsAppTemplate('admin_to_store');
                storeMsg = renderTemplate(storeTemplate, {
                    businessName: businessData.name || 'Tienda',
                    customerName,
                    customerPhone,
                    orderType,
                    references: referencesStore,
                    productsList: productsListWithPrice,
                    total: storeReceives.toFixed(2),
                    storeSubtotal: storeReceives.toFixed(2),
                    commissionAmount: commissionAmount.toFixed(2),
                    paymentDetailsBlock,
                    deliveryCostLine,
                    locationLine
                });
            }

            urls.store = `https://wa.me/${normalizePhoneForWhatsApp(storePhone)}?text=${encodeURIComponent(storeMsg)}`;
        }

        // 3. Generate Customer URL
        if (customerPhoneRaw) {
            const initialMessage = orderData.timing?.type === 'scheduled' ? 'Tu pedido está agendado!' : 'Tu pedido está en preparación!';
            const deliveryInfo = orderData.delivery?.type === 'delivery' ? references : 'Retiro en tienda';
            let orderLinkLine = `\nVer tu orden: https://fuddi.shop/o/${encodeURIComponent(orderId)}`;

            const customerTemplate = await getWhatsAppTemplate('customer_status');
            const customerMsg = renderTemplate(customerTemplate, {
                initialMessage,
                deliveryInfo,
                orderType,
                productsList: productsListStandard,
                subtotal: subtotal.toFixed(2),
                deliveryCostLine: orderData.delivery?.type === 'delivery' ? `Envío: $${(orderData.delivery?.deliveryCost || 0).toFixed(2)}\n` : '',
                customerTotalBlock: (paymentMethodKey === 'cash' || paymentMethodKey === 'mixed') ? `*Total:* $${totalAmount.toFixed(2)}\n\n` : '',
                paymentMethod: paymentMethodName,
                orderLinkLine
            });
            urls.customer = `https://wa.me/${normalizePhoneForWhatsApp(customerPhoneRaw)}?text=${encodeURIComponent(customerMsg)}`;
        }

        // 4. Generate Delivery URL
        if (deliveryId) {
            let deliveryPhone = '';
            try {
                const deliveryDoc = await admin.firestore().collection('deliveries').doc(deliveryId).get();
                if (deliveryDoc.exists) {
                    deliveryPhone = deliveryDoc.data().celular || '';
                }
            } catch (e) {
                console.error('Error fetching delivery phone for WhatsApp link:', e);
            }

            if (deliveryPhone) {
                const bizPhoneStr = businessData.phone ? `+593${businessData.phone.replace(/\D/g, '').replace(/^0/, '')}` : '';
                const deliverySection = orderData.delivery?.type === 'delivery'
                    ? `*Detalles de la entrega*\n${orderType}\nReferencias: ${references}\n${locationLink ? `Ubicación: ${locationLink}\n` : ''}`
                    : '';

                const templateKey = orderData.delivery?.type === 'delivery' ? 'delivery_assignment' : 'pickup_store_notification';
                const deliveryTemplate = await getWhatsAppTemplate(templateKey);
                const hasCreditsPlaceholder = deliveryTemplate.includes('{{creditsLine}}');
                const hasDeliveryCostPlaceholder = deliveryTemplate.includes('{{deliveryCostLine}}');
                const baseDeliveryCostLine = orderData.delivery?.type === 'delivery' ? `Envío: $${deliveryCost.toFixed(2)}\n` : '';
                const deliveryPaymentBlock = (!hasCreditsPlaceholder && !hasDeliveryCostPlaceholder && creditsLine)
                    ? `${creditsLine}${paymentDetailsBlock}`
                    : paymentDetailsBlock;
                const deliveryMsg = renderTemplate(deliveryTemplate, {
                    businessName: businessData.name || 'Tienda',
                    businessPhoneLine: bizPhoneStr ? `${bizPhoneStr}` : '',
                    customerName,
                    customerPhone,
                    deliverySection,
                    pickupLine: '🏪 Retiro en tienda',
                    orderType,
                    references,
                    locationLine,
                    productsList: productsListStandard,
                    subtotal: `$${subtotal.toFixed(2)}`,
                    deliveryCostLine: hasCreditsPlaceholder ? baseDeliveryCostLine : (baseDeliveryCostLine + creditsLine),
                    creditsLine: hasCreditsPlaceholder ? creditsLine : '',
                    paymentDetailsBlock: deliveryPaymentBlock,
                    total: totalAmount.toFixed(2)
                });
                urls.delivery = `https://wa.me/${normalizePhoneForWhatsApp(deliveryPhone)}?text=${encodeURIComponent(deliveryMsg)}`;
            }
        }
    } catch (e) {
        console.error('Error generating WhatsApp URLs:', e);
    }

    return urls;
}

/**
 * Enviar notificación de admin con URLs de WhatsApp directas
 */
async function sendAdminNewOrderNotification(businessData, orderData, orderId) {
    console.log(`🔍 [sendAdminNewOrderNotification] Iniciando para orden ${orderId}`);

    if (orderData?.createdByAdmin) {
        console.log(`ℹ️ [sendAdminNewOrderNotification] Orden ${orderId} fue creada por la propia tienda (createdByAdmin: true), omitiendo notificación.`);
        return false;
    }

    if (!businessData) {
        console.warn(`⚠️ [Telegram] No se encontró datos del negocio para orden ${orderId}`);
        return false;
    }

    // VALIDAR TOKEN
    if (!ADMIN_BOT_TOKEN) {
        console.error(`❌ [Telegram] ADMIN_BOT_TOKEN no está configurado.`);
        return false;
    }

    const businessName = businessData.name || 'Tienda';

    // Obtener Chat ID del admin desde Firestore y enviar notificación
    try {
        // Generar mensaje base para Telegram
        const { text: telegramText } = await formatTelegramMessage({ ...orderData, id: orderId }, businessName, 'admin_to_store', businessData);
        console.log(`📝 [Admin Notification] Mensaje Telegram formateado. Longitud: ${telegramText.length}`);

        const adminDoc = await admin.firestore().collection('settings').doc('admin_telegram').get();
        if (!adminDoc.exists || !adminDoc.data().chatId) {
            console.warn('⚠️ [Telegram] Chat ID de admin no encontrado en settings/admin_telegram.');
            return false;
        }

        const chatId = adminDoc.data().chatId;
        const linkPreviewOptions = { is_disabled: true };

        const appUrl = await getAppUrl();
        const cleanAppUrl = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;

        const waUrls = await generateWhatsAppUrlsForOrder(businessData, orderData, orderId);

        const replyMarkup = {
            inline_keyboard: [
                [
                    { text: "📱 Gestionar Pedido (Mini App)", web_app: { url: `${cleanAppUrl}/tma?orderId=${orderId}` } }
                ]
            ]
        };

        const waRow = [];
        if (waUrls.customer) {
            waRow.push({ text: "💬 WhatsApp Cliente", url: waUrls.customer });
        }
        if (waUrls.store) {
            waRow.push({ text: "🏪 WhatsApp Tienda", url: waUrls.store });
        }
        if (waUrls.delivery) {
            waRow.push({ text: "🛵 WhatsApp Delivery", url: waUrls.delivery });
        }

        if (waRow.length > 0) {
            replyMarkup.inline_keyboard.push(waRow);
        }

        const result = await sendTelegramMessageGeneric(ADMIN_BOT_TOKEN, chatId, telegramText, replyMarkup, linkPreviewOptions);

        if (result && result.ok && result.result) {
            console.log(`✅ Notificación (Admin Bot) enviada exitosamente para orden ${orderId}`);
            try {
                await admin.firestore().collection('orders').doc(orderId).update({
                    telegramAdminMessage: {
                        chatId: chatId.toString(),
                        messageId: result.result.message_id
                    }
                });
                console.log(`📝 [Telegram] Referencia de mensaje admin guardada en orden ${orderId}. MessageId: ${result.result.message_id}`);
            } catch (saveErr) {
                console.error(`❌ [Telegram] Error guardando referencia de mensaje admin:`, saveErr);
            }
            return true;
        } else if (result) {
            console.error(`❌ [Telegram] Error en respuesta para admin:`, {
                ok: result.ok,
                errorCode: result.error_code,
                description: result.description
            });
            return false;
        } else {
            console.error(`❌ [Telegram] Fallo al enviar notificación a admin`);
            return false;
        }
    } catch (error) {
        console.error(`❌ [Telegram] Error en sendAdminNewOrderNotification:`, error);
        return false;
    }
}

/**
 * Webhook para el bot de ADMIN
 */
async function handleAdminWebhook(req, res) {
    try {
        const update = req.body;
        console.log('📬 Admin Bot Update:', JSON.stringify(update));

        if (update.message && update.message.text) {
            const text = update.message.text;
            const chatId = update.message.chat.id;

            if (text.startsWith('/start')) {
                // Guardar el Chat ID del admin en Firestore
                await admin.firestore().collection('settings').doc('admin_telegram').set({
                    chatId: chatId.toString(),
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                await sendTelegramMessageGeneric(ADMIN_BOT_TOKEN, chatId, "✅ <b>¡Bot de Admin vinculado con éxito!</b>\n\nDesde ahora recibirás notificaciones aquí de cada orden creada en Fuddi.");
            }
        }

        return res.status(200).send('ok');
    } catch (error) {
        console.error('❌ Error en Admin Webhook:', error);
        return res.status(500).send('error');
    }
}

module.exports = {
    formatTelegramMessage,
    sendStoreTelegramMessage,
    sendDeliveryTelegramMessage,
    sendAdminTelegramMessage, // Exportado
    sendCustomerTelegramMessage,
    handleStoreWebhook,
    handleDeliveryWebhook,
    handleCustomerWebhook,
    handleAdminWebhook, // Exportado
    sendDeliveryTelegramNotification,
    sendBusinessTelegramNotification,
    sendBusinessReminderNotification,
    deleteBusinessReminderTelegramMessages, // Exportado - Borrar recordatorio al entregar pedido
    deleteStoreTelegramMessage, // Exportado - Eliminar mensaje de bot de tienda
    updateBusinessTelegramMessage,
    sendCustomerTelegramNotification,
    sendAdminNewOrderNotification,  // Exportado - Nueva función para admin con URLs
    sendBroadcastToCustomers, // Exportado - Enviar mensajes a todos los clientes
    updateDeliveryTelegramMessage, // Exportado - Actualizar mensaje del delivery si cambia la orden
    updateAdminTelegramMessage, // Exportado - Actualizar mensaje del admin si cambia la orden
    updateReassignedDeliveryTelegramMessage,
    updateCancelledDeliveryTelegramMessage
};
