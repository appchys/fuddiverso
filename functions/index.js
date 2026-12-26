/**
 * Cloud Functions para Fuddiverso
 * - Enviar email cuando se crea una nueva orden
 * - Notificaciones de cambios de estado
 * - Notificaciones a repartidores (Email y Telegram)
 */

const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onRequest } = require("firebase-functions/v2/https");
const admin = require('firebase-admin');
const cors = require('cors')({ origin: true });

// Inicializar la app antes que cualquier otro módulo
admin.initializeApp();

const emailServices = require('./email');
const telegramServices = require('./telegram');
const deliveryServices = require('./delivery');
const { getBusinessAdminEmails } = require('./utils');

/**
 * Cloud Function: Enviar email cuando se crea una nueva orden
 */
async function sendOrderEmailLogic(order, orderId) {
  return emailServices.sendOrderCreatedEmail(order, orderId);
}

/**
 * Cloud Function: Notificar cambio de estado de orden (opcional)
 */
async function onOrderStatusChangeLogic(beforeData, afterData, orderId) {
  // Solo procesar si cambió el estado
  if (beforeData.status === afterData.status) {
    return;
  }
  console.log(`📌 Orden ${orderId}: Estado cambió de "${beforeData.status}" a "${afterData.status}"`);

  // Notificar al cliente por Telegram
  await telegramServices.sendCustomerTelegramNotification(afterData, orderId);

  // Actualizar mensaje de la Tienda (Store) si existe la referencia
  if (afterData.telegramBusinessMessages && afterData.telegramBusinessMessages.length > 0) {
    try {
      await telegramServices.updateBusinessTelegramMessage(afterData, orderId, false);
      console.log(`✅ [Telegram] Mensaje de tienda actualizado por cambio de estado a ${afterData.status} para orden ${orderId}`);
    } catch (err) {
      console.error(`❌ [Telegram] Error actualizando mensaje de tienda por cambio de estado para orden ${orderId}:`, err);
    }
  }

  // Si la orden fue entregada, borrar el mensaje de recordatorio enviado a la tienda y acreditar referido si aplica
  if (afterData.status === 'delivered') {
    try {
      await telegramServices.deleteBusinessReminderTelegramMessages(afterData, orderId);
      console.log(`✅ [Telegram] Recordatorio de tienda eliminado tras entrega de orden ${orderId}`);
    } catch (err) {
      console.error(`❌ [Telegram] Error eliminando recordatorio de tienda para orden ${orderId}:`, err);
    }

    if (afterData.referralCode && afterData.businessId) {
      try {
        const db = admin.firestore();
        const referralsSnap = await db.collection('referrals')
          .where('referralCode', '==', afterData.referralCode)
          .limit(1)
          .get();

        if (!referralsSnap.empty) {
          const referral = referralsSnap.docs[0].data();
          const referrerId = referral.createdBy;
          const customerId = afterData.customer?.id || afterData.customer?.phone || '';

          if (referrerId && referrerId !== customerId) {
            const creditsSnap = await db.collection('userCredits')
              .where('userId', '==', referrerId)
              .limit(1)
              .get();

            const referralRecord = {
              referralCode: afterData.referralCode,
              referredUserId: customerId,
              orderId,
              creditAmount: 0.25,
              status: 'completed',
              createdAt: new Date(),
              completedAt: new Date()
            };

            if (!creditsSnap.empty) {
              const docRef = creditsSnap.docs[0].ref;
              const currentData = creditsSnap.docs[0].data();
              const existingReferrals = currentData.referrals || [];
              if (!existingReferrals.some(r => r.orderId === orderId)) {
                await docRef.update({
                  totalCredits: admin.firestore.FieldValue.increment(0.25),
                  availableCredits: admin.firestore.FieldValue.increment(0.25),
                  referrals: [...existingReferrals, referralRecord],
                  updatedAt: admin.firestore.FieldValue.serverTimestamp()
                });
                console.log(`✅ [Referidos] Acreditados $0.25 a ${referrerId} por orden ${orderId}`);
              }
            } else {
              await db.collection('userCredits').add({
                userId: referrerId,
                businessId: afterData.businessId,
                totalCredits: 0.25,
                availableCredits: 0.25,
                usedCredits: 0,
                referrals: [referralRecord],
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
              console.log(`✅ [Referidos] Creado registro de créditos ($0.25) para ${referrerId} por orden ${orderId}`);
            }
          }
        }
      } catch (refErr) {
        console.error(`❌ [Referidos] Error acreditando referido para orden ${orderId}:`, refErr);
      }
    }
  }

  // Actualizar mensaje del Administrador si existe la referencia
  if (afterData.telegramAdminMessage) {
    try {
      await telegramServices.updateAdminTelegramMessage(afterData, orderId, false);
      console.log(`✅ [Telegram] Mensaje de admin actualizado por cambio de estado a ${afterData.status} para orden ${orderId}`);
    } catch (err) {
      console.error(`❌ [Telegram] Error actualizando mensaje de admin por cambio de estado para orden ${orderId}:`, err);
    }
  }

  // Si pasa a cancelado, actualizar mensaje del delivery anterior/actual indicando cancelación
  if (afterData.status === 'cancelled') {
    const deliveryMsg = afterData.telegramDeliveryMessage || beforeData.telegramDeliveryMessage;
    if (deliveryMsg) {
      try {
        console.log(`🔄 [Telegram] Pedido ${orderId} cancelado. Actualizando mensaje del delivery (${deliveryMsg.chatId})...`);
        let businessName = afterData.businessName;
        if (!businessName && afterData.businessId) {
          const businessDoc = await admin.firestore().collection('businesses').doc(afterData.businessId).get();
          if (businessDoc.exists) businessName = businessDoc.data().name;
        }
        if (!businessName) businessName = 'Negocio';

        await telegramServices.updateCancelledDeliveryTelegramMessage(deliveryMsg, businessName);
      } catch (error) {
        console.error('❌ Error al actualizar mensaje de delivery cancelado:', error);
      }
    }
  }
}

/**
 * Cloud Function: Crear notificación en el panel cuando llega una nueva orden
 */
async function createOrderNotificationLogic(order, orderId) {
  // Omitir notificaciones de nuevos pedidos en la base de datos por solicitud del negocio
  console.log(`ℹ️ Omitiendo creación de notificación en panel para orden ${orderId} por solicitud (ya no se desean notificaciones de nuevos pedidos en el dashboard).`);
  return;

  // Ignorar órdenes creadas por administradores
  if (order.createdByAdmin) {
    console.log(`ℹ️ Orden ${orderId} creada por admin, omitiendo notificación.`);
    return;
  }

  if (!order.businessId) {
    console.warn(`⚠️ Orden ${orderId} no tiene businessId, no se puede crear notificación.`);
    return;
  }

  try {
    console.log(`🔔 Creando notificación para orden: ${orderId} en negocio: ${order.businessId}`);
    const customerName = order.customer?.name || 'Cliente';

    const notificationData = {
      orderId: orderId,
      type: 'new_order',
      title: `${customerName} ha realizado un pedido`,
      message: `Total: $${order.total?.toFixed(2) || '0.00'}`,
      read: false,
      orderData: {
        id: orderId,
        customer: order.customer,
        items: order.items?.map(item => ({
          ...item,
          name: item.variant?.name ? `${item.name} - ${item.variant.name}` : item.name
        })) || [],
        total: order.total,
        status: order.status
      },
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    };

    await admin.firestore()
      .collection('businesses')
      .doc(order.businessId)
      .collection('notifications')
      .add(notificationData);

    console.log(`✅ Notificación creada exitosamente para orden ${orderId}`);
  } catch (error) {
    console.error(`❌ Error creando notificación para orden ${orderId}:`, error);
  }
}

/**
 * Cloud Function: Notificar cuando un cliente empieza el checkout
 */
exports.onCheckoutProgressUpdate = onDocumentCreated("checkoutProgress/{docId}", async (event) => {
  const afterData = event.data.data();
  if (!afterData) return;

  const docId = event.params.docId;
  const clientId = afterData.clientId;
  const businessId = afterData.businessId;

  if (!clientId || !businessId) {
    console.warn(`⚠️ Documento ${docId} no tiene clientId o businessId`);
    return;
  }

  try {
    console.log(`🛒 Cliente ${clientId} empezó checkout en negocio ${businessId}`);

    // Obtener datos del negocio
    let businessData = {};
    const businessDoc = await admin.firestore().collection('businesses').doc(businessId).get();
    if (businessDoc.exists) {
      businessData = businessDoc.data();
    } else {
      console.warn(`⚠️ No se encontró el negocio ${businessId}`);
      return;
    }

    // Obtener datos del cliente (opcional, si solo necesitamos nombre)
    let clientData = {};
    try {
      const clientDoc = await admin.firestore().collection('clients').doc(clientId).get();
      if (clientDoc.exists) clientData = clientDoc.data();
    } catch (e) {
      console.warn(`⚠️ No se pudo obtener datos del cliente ${clientId}:`, e.message);
    }

    await emailServices.sendCheckoutProgressEmail(clientData, businessData, clientId, businessId);

  } catch (error) {
    console.error(`❌ Error en onCheckoutProgressUpdate para ${docId}:`, error);
  }
});

/**
 * Función común para notificar al delivery (Email + Telegram)
 */
async function notifyDeliveryCommon(orderData, orderId, deliveryId, businessId) {
  try {
    // Obtener datos del delivery
    const deliveryDoc = await admin.firestore().collection('deliveries').doc(deliveryId).get();
    if (!deliveryDoc.exists) {
      console.warn(`⚠️ Delivery ${deliveryId} no encontrado`);
      return;
    }
    const deliveryData = deliveryDoc.data();
    const deliveryEmail = deliveryData.email;

    // Obtener datos del negocio
    let businessData = {};
    let businessName = 'Negocio';
    if (businessId) {
      const businessDoc = await admin.firestore().collection('businesses').doc(businessId).get();
      if (businessDoc.exists) {
        businessData = businessDoc.data();
        businessName = businessData.name || businessName;
      }
    }

    // Obtener datos del cliente
    let customerName = orderData.customer?.name || 'Cliente no especificado';
    let customerPhone = orderData.customer?.phone || 'No registrado';
    if (orderData.customer?.id) {
      const clientDoc = await admin.firestore().collection('clients').doc(orderData.customer.id).get();
      if (clientDoc.exists) {
        const clientData = clientDoc.data();
        customerName = clientData.nombres || customerName;
        customerPhone = clientData.celular || customerPhone;
      }
    }

    // Enviar Email
    const emailNotificationsEnabled = deliveryData.emailNotificationsEnabled === true;
    if (deliveryEmail) {
      if (emailNotificationsEnabled) {
        await emailServices.sendDeliveryAssignmentEmail(orderData, orderId, deliveryEmail, customerName, customerPhone, businessData);
      } else {
        console.log(`ℹ️ Notificaciones por correo desactivadas para el delivery ${deliveryId} (${deliveryData.nombres || ''})`);
      }
    } else {
      console.warn(`⚠️ Delivery ${deliveryId} no tiene email`);
    }

    // Enviar Telegram
    const enrichedOrderData = {
      ...orderData,
      customer: {
        ...orderData.customer,
        name: customerName,
        phone: customerPhone !== 'No registrado' ? customerPhone : (orderData.customer?.phone || '')
      }
    };
    await telegramServices.sendDeliveryTelegramNotification(deliveryData, enrichedOrderData, orderId, businessName);

    // Enviar Push FCM de alta prioridad a la App Android Fuddi Delivery
    try {
      await sendDeliveryFcmPushOnAssignment(deliveryData, deliveryId, enrichedOrderData, orderId, businessName, customerName);
    } catch (fcmErr) {
      console.error(`❌ [FCM Delivery] Error enviando push para orden ${orderId} al delivery ${deliveryId}:`, fcmErr.message);
    }

  } catch (error) {
    console.error(`❌ Error en notificaciones de delivery para orden ${orderId}:`, error);
  }
}

/**
 * Envía una notificación Push FCM de alta prioridad a la app Android Fuddi Delivery
 * cuando se asigna un pedido al repartidor (funciona incluso con la app cerrada).
 */
async function sendDeliveryFcmPushOnAssignment(deliveryData, deliveryId, orderData, orderId, businessName, customerName) {
  if (!deliveryId) return;
  if (orderData.status === 'borrador' || orderData.status === 'delivered' || orderData.status === 'cancelled') return;

  const sector = orderData.delivery?.sector || '';
  const totalAmount = typeof orderData.total === 'number' ? orderData.total.toFixed(2) : (orderData.total || '0.00');
  const finalTitle = '¡Nuevo Pedido Asignado! 🛵';
  const finalBody = `${businessName} → ${customerName}${sector ? ` (${sector})` : ''} • Total: $${totalAmount}`;

  const dataPayload = {
    type: 'delivery_assigned',
    deliveryId: String(deliveryId),
    orderId: String(orderId || ''),
    title: String(finalTitle),
    body: String(finalBody),
    message: String(finalBody)
  };

  const androidConfig = {
    priority: 'high',
    ttl: 3600 * 1000
  };

  const messaging = admin.messaging();
  let deliveredDirectly = false;

  try {
    const rawTokens = Array.isArray(deliveryData?.fcmTokens)
      ? deliveryData.fcmTokens.filter(t => typeof t === 'string' && t.trim().length > 0).map(t => t.trim())
      : [];
    const tokens = [...new Set(rawTokens)];

    if (tokens.length > 0) {
      const multiRes = await messaging.sendEachForMulticast({
        tokens,
        data: dataPayload,
        android: androidConfig
      });
      if (multiRes.successCount > 0) {
        deliveredDirectly = true;
      }
      console.log(`✅ [FCM Delivery] Push directo enviado a ${tokens.length} dispositivos para orden ${orderId} (éxitos: ${multiRes.successCount})`);
    }
  } catch (err) {
    console.warn(`⚠️ [FCM Delivery] Error enviando a tokens directos para delivery ${deliveryId}:`, err.message);
  }

  if (!deliveredDirectly) {
    const sanitizedId = String(deliveryId).trim().replace(/[^a-zA-Z0-9-_.~%]/g, '_');
    const topic = `delivery_${sanitizedId}`;
    try {
      const topicRes = await messaging.send({
        topic,
        data: dataPayload,
        android: androidConfig
      });
      console.log(`✅ [FCM Delivery] Push enviado a topic fallback ${topic} para orden ${orderId}:`, topicRes);
    } catch (err) {
      console.warn(`⚠️ [FCM Delivery] Error enviando a topic ${topic}:`, err.message);
    }
  }
}

async function notifyDeliveryOnOrderCreationLogic(orderData, orderId) {
  const assignedDeliveryId = orderData.delivery?.assignedDelivery;
  if (!assignedDeliveryId) return;

  console.log(`📦 Nueva orden ${orderId} creada con delivery: ${assignedDeliveryId}`);
  await notifyDeliveryCommon(orderData, orderId, assignedDeliveryId, orderData.businessId);
}

/**
 * Resuelve todos los IDs de tiendas involucradas en una orden (principal + tiendas aliadas compartidas).
 */
function getOrderTargetBusinessIds(orderData) {
  const ids = new Set();
  const primaryId = orderData?.businessId || orderData?.businessSnapshot?.id;
  if (primaryId) ids.add(String(primaryId).trim());
  if (Array.isArray(orderData?.businessIds)) {
    orderData.businessIds.forEach(id => {
      if (id) ids.add(String(id).trim());
    });
  }
  if (Array.isArray(orderData?.items)) {
    orderData.items.forEach(item => {
      if (item?.originalBusinessId) ids.add(String(item.originalBusinessId).trim());
    });
  }
  return Array.from(ids).filter(Boolean);
}

/**
 * Notificar a la tienda (y tiendas aliadas en pedidos compartidos) por Telegram cuando se crea una orden desde checkout
 */
async function notifyBusinessTelegramOnOrderCreation(orderData, orderId) {
  const targetBusinessIds = getOrderTargetBusinessIds(orderData);
  if (targetBusinessIds.length === 0) {
    console.warn(`⚠️ Orden ${orderId} no tiene businessId, no se puede notificar a la tienda.`);
    return;
  }

  // No notificar si el pedido es un borrador
  if (orderData.status === 'borrador') {
    console.log(`ℹ️ Orden ${orderId} es un borrador, omitiendo notificación a la tienda.`);
    return;
  }

  await Promise.allSettled(targetBusinessIds.map(async (targetBizId) => {
    try {
      console.log(`📬 [Telegram] Obteniendo datos de negocio ${targetBizId} para notificación...`);
      const businessDoc = await admin.firestore().collection('businesses').doc(targetBizId).get();
      if (!businessDoc.exists) {
        console.warn(`⚠️ Negocio ${targetBizId} no encontrado`);
        return;
      }

      const businessData = { id: businessDoc.id, ...businessDoc.data() };

      // Verificar si las notificaciones de Telegram están activadas para la tienda
      if (businessData.notificationSettings?.telegramEnabled === false) {
        console.log(`ℹ️ Notificaciones de Telegram desactivadas para tienda ${businessData.name || targetBizId}, omitiendo.`);
        return;
      }

      const isPartnerStoreInSharedOrder =
        Boolean(orderData.businessId) && String(orderData.businessId) !== String(targetBizId);
      const notifyClient = businessData.notificationSettings?.telegramOrderClient !== false;
      const notifyManual = businessData.notificationSettings?.telegramOrderManual === true;

      if (orderData.createdByAdmin && !notifyManual && !isPartnerStoreInSharedOrder) {
        console.log(`ℹ️ Orden ${orderId} creada por admin y notificación manual desactivada, omitiendo.`);
        return;
      }

      if (!orderData.createdByAdmin && !notifyClient) {
        console.log(`ℹ️ Orden ${orderId} de cliente y notificación Telegram de pedidos de clientes desactivada, omitiendo.`);
        return;
      }

      console.log(`📨 [Telegram] Enviando notificación a tienda ${businessData.name || 'desconocida'}...`);
      await telegramServices.sendBusinessTelegramNotification(businessData, orderData, orderId, 'admin_to_store');
    } catch (error) {
      console.error(`❌ Error enviando notificación de Telegram a tienda ${targetBizId} para orden ${orderId}:`, error);
    }
  }));
}

/**
 * Notificar al administrador por Telegram cuando se crea una orden
 */
async function notifyAdminTelegramOnOrderCreation(orderData, orderId) {
  try {
    console.log(`📨 [Telegram Admin] Preparando notificación para Admin de orden ${orderId}...`);
    
    // Solo notificar si la orden fue realizada por el cliente (createdByAdmin es false/falsy)
    if (orderData.createdByAdmin) {
      console.log(`ℹ️ Orden ${orderId} fue creada por la propia tienda (createdByAdmin: true), omitiendo notificación a Admin.`);
      return;
    }

    if (orderData.status === 'borrador') {
      console.log(`ℹ️ Orden ${orderId} es un borrador, omitiendo notificación a Admin.`);
      return;
    }

    // Obtener datos del negocio
    let businessData = {};
    if (orderData.businessId) {
      const businessDoc = await admin.firestore().collection('businesses').doc(orderData.businessId).get();
      if (businessDoc.exists) {
        businessData = businessDoc.data();
      }
    }

    if (!businessData.name) {
      businessData.name = 'Negocio';
    }

    const normalizedBusinessName = String(businessData.name || '').trim().toLowerCase();
    const normalizedUsername = String(businessData.username || '').trim().toLowerCase();
    const isMunchysBusiness =
      orderData.businessId === '0FeNtdYThoTRMPJ6qaS7' ||
      normalizedBusinessName === 'munchys' ||
      normalizedUsername === 'munchys';

    if (isMunchysBusiness) {
      console.log(`ℹ️ Orden ${orderId} es de munchys, omitiendo notificación al admin bot.`);
      return;
    }

    const notificationSent = await telegramServices.sendAdminNewOrderNotification(businessData, orderData, orderId);
    if (notificationSent) {
      console.log(`✅ [Telegram Admin] Notificación enviada exitosamente para orden ${orderId}`);
    } else {
      console.warn(`⚠️ [Telegram Admin] No se pudo enviar la notificación para orden ${orderId}. Revisa el estado del bot o del chat.`);
    }
  } catch (error) {
    console.error(`❌ Error enviando notificación de Telegram a Admin para orden ${orderId}:`, error);
  }
}


async function notifyDeliveryAssignmentLogic(beforeData, afterData, orderId) {
  const beforeDeliveryId = beforeData.delivery?.assignedDelivery;
  const afterDeliveryId = afterData.delivery?.assignedDelivery;

  if (beforeDeliveryId === afterDeliveryId) {
    console.log(`ℹ️ Orden ${orderId} delivery no cambió`);
    return;
  }

  // Si había un delivery asignado antes y cambió (a otro o a ninguno, sin ser un descarte iniciado por el propio delivery)
  if (beforeDeliveryId && beforeData.telegramDeliveryMessage) {
    const isDiscardedByDelivery = (afterData.delivery?.rejectedBy || []).includes(beforeDeliveryId) &&
                                  !(beforeData.delivery?.rejectedBy || []).includes(beforeDeliveryId);

    if (!isDiscardedByDelivery) {
      try {
        console.log(`🔄 [Telegram] Pedido ${orderId} reasignado/desvinculado. Actualizando mensaje del delivery anterior (${beforeDeliveryId})...`);
        let businessName = afterData.businessName;
        if (!businessName && afterData.businessId) {
          const businessDoc = await admin.firestore().collection('businesses').doc(afterData.businessId).get();
          if (businessDoc.exists) businessName = businessDoc.data().name;
        }
        if (!businessName) businessName = 'Negocio';
        await telegramServices.updateReassignedDeliveryTelegramMessage(
          beforeData.telegramDeliveryMessage,
          businessName
        );
      } catch (error) {
        console.error('❌ Error al actualizar mensaje de delivery anterior:', error);
      }
    }
  }

  if (!afterDeliveryId) {
    console.log(`ℹ️ Orden ${orderId} no tiene delivery asignado`);
    return;
  }

  console.log(`📦 Orden ${orderId} asignada al delivery: ${afterDeliveryId}`);
  await notifyDeliveryCommon(afterData, orderId, afterDeliveryId, afterData.businessId);

  // Notificar al cliente por Telegram (Opcional: podrías querer notificar específicamente que ya hay repartidor)
  await telegramServices.sendCustomerTelegramNotification(afterData, orderId);
}

/**
 * Cloud Function: Único disparador para CREACIÓN de órdenes
 */
/**
 * Cloud Function: Vincular automáticamente telegramChatId del cliente a la orden
 */
async function linkCustomerTelegramToOrderLogic(order, orderId) {
  // Si la orden ya tiene telegramChatId, no hacer nada
  if (order.customer?.telegramChatId) {
    console.log(`✅ Orden ${orderId} ya tiene telegramChatId: ${order.customer.telegramChatId}`);
    return;
  }

  let clientId = order.customer?.id || order.clientId;
  const clientPhone = order.customer?.phone;

  // Si no hay clientId pero hay teléfono, intentar buscar por teléfono
  if (!clientId && clientPhone) {
    console.log(`🔍 Buscando cliente por teléfono: ${clientPhone}`);
    try {
      const clientsSnapshot = await admin.firestore().collection('clients')
        .where('celular', '==', clientPhone)
        .limit(1)
        .get();

      if (!clientsSnapshot.empty) {
        clientId = clientsSnapshot.docs[0].id;
        console.log(`✅ Cliente encontrado por teléfono: ${clientId}`);
      } else {
        console.warn(`⚠️ No se encontró cliente con teléfono: ${clientPhone}`);
      }
    } catch (err) {
      console.error(`❌ Error buscando cliente por teléfono en orden ${orderId}:`, err);
    }
  }

  // Si aún no tenemos clientId, no podemos proceder
  if (!clientId) {
    console.warn(`⚠️ No se puede encontrar cliente para orden ${orderId} (sin ID ni teléfono)`);
    return;
  }

  try {
    // Buscar el cliente en Firestore
    const clientDoc = await admin.firestore().collection('clients').doc(clientId).get();

    if (clientDoc.exists) {
      const clientData = clientDoc.data();
      const telegramChatId = clientData.telegramChatId;

      if (telegramChatId) {
        console.log(`🔗 Vinculando telegramChatId de cliente ${clientId} a orden ${orderId}`);

        // Actualizar la orden con el telegramChatId del cliente Y el clientId si no estaba
        const updateData = {
          customer: {
            ...order.customer,
            telegramChatId: telegramChatId,
            // Guardar el cliente ID si no lo estaba
            ...(order.customer?.id ? {} : { id: clientId })
          }
        };

        await admin.firestore().collection('orders').doc(orderId).update(updateData);

        console.log(`✅ TelegramChatId vinculado a orden ${orderId}: ${telegramChatId}`);
      } else {
        console.log(`ℹ️ Cliente ${clientId} encontrado pero sin telegramChatId`);
      }
    } else {
      console.warn(`⚠️ Cliente ${clientId} no encontrado en Firestore`);
    }
  } catch (error) {
    console.error(`❌ Error vinculando telegramChatId a orden ${orderId}:`, error);
  }
}

function sanitizeTopicName(raw) {
  return String(raw || '').trim().replace(/[^a-zA-Z0-9-_.~%]/g, '_');
}

exports.onOrderCreated = onDocumentCreated("orders/{orderId}", async (event) => {
  const snap = event.data;
  if (!snap) return;
  const order = snap.data();
  const orderId = event.params.orderId;

  console.log(`🚀 [CONSOLIDADO] Procesando CREACIÓN de orden: ${orderId}`);
  console.log(`📋 [Order Details] businessId: ${order.businessId}, customer: ${order.customer?.name}, createdByAdmin: ${order.createdByAdmin}, status: ${order.status}`);

  if (order.status === 'borrador') {
    console.log(`ℹ️ Orden ${orderId} es un borrador, omitiendo notificaciones, FCM push y procesamiento de creación.`);
    return;
  }


function sanitizeTopicName(raw) {
  return String(raw || '').trim().replace(/[^a-zA-Z0-9-_.~%]/g, '_');
}

async function sendStoreFcmPushOnOrderCreation(order, orderId) {
  const targetBusinessIds = getOrderTargetBusinessIds(order);
  if (targetBusinessIds.length === 0) {
    console.warn(`[FCM] Orden ${orderId} no tiene businessId, omitiendo push.`);
    return;
  }

  const isSharedOrder = targetBusinessIds.length > 1;
  const primaryBizId = String(order.businessId || order.businessSnapshot?.id || '').trim();
  const customerName = order.customer?.name || 'Cliente';
  const messaging = admin.messaging();

  await Promise.allSettled(targetBusinessIds.map(async (businessId) => {
    const storeItems = isSharedOrder && Array.isArray(order.items)
      ? order.items.filter(it => String(it?.originalBusinessId || primaryBizId).trim() === businessId)
      : (Array.isArray(order.items) ? order.items : []);
    const effectiveItems = storeItems.length > 0 ? storeItems : (Array.isArray(order.items) ? order.items : []);
    const itemCount = effectiveItems.reduce((acc, it) => acc + (Number(it?.quantity) || 1), 0);
    const storeAmount = isSharedOrder
      ? effectiveItems.reduce((acc, it) => acc + (Number(it?.price || 0) * (Number(it?.quantity) || 1)), 0).toFixed(2)
      : (typeof order.total === 'number' ? order.total.toFixed(2) : (order.total || '0.00'));

    const finalTitle = isSharedOrder ? '¡Nuevo Pedido Compartido! 🤝' : '¡Nuevo Pedido Recibido! 🛍️';
    const finalBody = `Cliente: ${customerName}${itemCount > 0 ? ` • ${itemCount} producto(s)` : ''} • ${isSharedOrder ? `Tu parte: $${storeAmount}` : `Total: $${storeAmount}`}`;

    const dataPayload = {
      type: 'new_order',
      businessId: String(businessId),
      orderId: String(orderId || ''),
      title: String(finalTitle),
      body: String(finalBody),
      message: String(finalBody)
    };

    const androidConfig = {
      priority: 'high',
      ttl: 3600 * 1000,
      notification: {
        channelId: 'fuddi_tienda_orders_alert_channel_v2',
        sound: 'default',
        priority: 'max',
        defaultVibrateTimings: true,
        defaultSound: true,
        visibility: 'public',
        tag: `order_${orderId}_${businessId}`
      }
    };

    let deliveredDirectly = false;

    // 1. Enviar directamente a los tokens únicos registrados en la tienda (evita enviar doble por topic + token)
    try {
      const bizDoc = await admin.firestore().collection('businesses').doc(businessId).get();
      if (bizDoc.exists) {
        const bizData = bizDoc.data() || {};
        const rawTokens = Array.isArray(bizData.fcmTokens)
          ? bizData.fcmTokens.filter(t => typeof t === 'string' && t.trim().length > 0).map(t => t.trim())
          : [];
        const tokens = [...new Set(rawTokens)];

        if (tokens.length > 0) {
          const multiRes = await messaging.sendEachForMulticast({
            tokens,
            notification: {
              title: finalTitle,
              body: finalBody
            },
            data: dataPayload,
            android: androidConfig
          });
          if (multiRes.successCount > 0) {
            deliveredDirectly = true;
          }
          console.log(`✅ [FCM] Push directo enviado a ${tokens.length} dispositivos de ${businessId} para orden ${orderId} (éxitos: ${multiRes.successCount})`);
        }
      }
    } catch (err) {
      console.warn(`⚠️ [FCM] Error enviando a tokens directos para negocio ${businessId}:`, err.message);
    }

    // 2. Fallback al topic de la tienda únicamente si no se entregó por token directo
    if (!deliveredDirectly) {
      const topic = `store_${sanitizeTopicName(businessId)}`;
      try {
        const topicRes = await messaging.send({
          topic,
          notification: {
            title: finalTitle,
            body: finalBody
          },
          data: dataPayload,
          android: androidConfig
        });
        console.log(`✅ [FCM] Push enviado a topic fallback ${topic} para orden ${orderId}:`, topicRes);
      } catch (err) {
        console.warn(`⚠️ [FCM] Error enviando a topic ${topic}:`, err.message);
      }
    }
  }));
}

  await Promise.allSettled([
    linkCustomerTelegramToOrderLogic(order, orderId),
    sendOrderEmailLogic(order, orderId),
    createOrderNotificationLogic(order, orderId),
    sendStoreFcmPushOnOrderCreation(order, orderId),
    notifyDeliveryOnOrderCreationLogic(order, orderId),
    notifyBusinessTelegramOnOrderCreation(order, orderId),
    notifyAdminTelegramOnOrderCreation(order, orderId)
  ]);
});

async function notifyStoreOnDeliveryAcceptanceLogic(beforeData, afterData, orderId) {
  const beforeStatus = beforeData.delivery?.acceptanceStatus;
  const afterStatus = afterData.delivery?.acceptanceStatus;

  // Si pasa de no aceptado a aceptado, actualizar mensaje
  if (beforeStatus !== 'accepted' && afterStatus === 'accepted') {
    console.log(`✅ Delivery aceptó orden ${orderId}. Actualizando mensaje de tienda.`);
    await telegramServices.updateBusinessTelegramMessage(afterData, orderId);
  }
}

/**
 * Cloud Function: Actualizar mensajes de Telegram de la tienda, admin y delivery si cambian datos clave
 */
async function updateTelegramMessagesOnOrderChange(beforeData, afterData, orderId) {
  // Comparar campos relevantes que cambiaron
  const fieldsChanged = [
    // Método de pago
    beforeData.payment?.method !== afterData.payment?.method,
    // Monto efectivo (pago mixto)
    beforeData.payment?.cashAmount !== afterData.payment?.cashAmount,
    // Total
    beforeData.total !== afterData.total,
    // Costo de envío
    beforeData.delivery?.deliveryCost !== afterData.delivery?.deliveryCost,
    // Dirección / referencias
    beforeData.delivery?.references !== afterData.delivery?.references,
    // Coordenadas
    beforeData.delivery?.latlong !== afterData.delivery?.latlong,
    // Items (comparar como JSON)
    JSON.stringify(beforeData.items) !== JSON.stringify(afterData.items),
    // Subtotal
    beforeData.subtotal !== afterData.subtotal,
    // Créditos aplicados
    beforeData.creditUsed !== afterData.creditUsed,
    beforeData.payment?.creditsAmount !== afterData.payment?.creditsAmount,
    // Tipo de entrega
    beforeData.delivery?.type !== afterData.delivery?.type,
    // Horario programado
    beforeData.timing?.scheduledTime !== afterData.timing?.scheduledTime,
    beforeData.timing?.type !== afterData.timing?.type,
  ];

  if (!fieldsChanged.some(Boolean)) {
    return; // Nada relevante cambió, no hacer nada
  }

  console.log(`🔄 [Telegram] Campos relevantes cambiaron en orden ${orderId}. Actualizando mensajes en Telegram...`);

  // 1. Actualizar mensaje de la Tienda (Store) si existe la referencia
  if (afterData.telegramBusinessMessages && afterData.telegramBusinessMessages.length > 0) {
    try {
      await telegramServices.updateBusinessTelegramMessage(afterData, orderId, true);
      console.log(`✅ [Telegram] Mensajes de tienda actualizados para orden ${orderId}`);
    } catch (err) {
      console.error(`❌ [Telegram] Error actualizando mensajes de tienda para orden ${orderId}:`, err);
    }
  }

  // 2. Actualizar mensaje del Administrador si existe la referencia
  if (afterData.telegramAdminMessage) {
    try {
      await telegramServices.updateAdminTelegramMessage(afterData, orderId, true);
      console.log(`✅ [Telegram] Mensaje de admin actualizado para orden ${orderId}`);
    } catch (err) {
      console.error(`❌ [Telegram] Error actualizando mensaje de admin para orden ${orderId}:`, err);
    }
  }

  // 3. Actualizar mensaje del Delivery (si tiene referencia y hay un delivery asignado)
  if (afterData.delivery?.assignedDelivery && afterData.telegramDeliveryMessage) {
    // Si el delivery asignado cambió en esta actualización, NO actualizamos el mensaje anterior
    // con los nuevos datos; la lógica de reasignación en notifyDeliveryAssignmentLogic se encarga de esto.
    const deliveryChanged = beforeData.delivery?.assignedDelivery !== afterData.delivery?.assignedDelivery;
    if (!deliveryChanged) {
      try {
        await telegramServices.updateDeliveryTelegramMessage(afterData, orderId);
        console.log(`✅ [Telegram] Mensaje de delivery actualizado para orden ${orderId}`);
      } catch (err) {
        console.error(`❌ [Telegram] Error actualizando mensaje de delivery para orden ${orderId}:`, err);
      }
    }
  }
}

/**
 * Cloud Function: Único disparador para ACTUALIZACIÓN de órdenes
 */
exports.onOrderUpdated = onDocumentUpdated("orders/{orderId}", async (event) => {
  const beforeData = event.data.before.data();
  const afterData = event.data.after.data();
  const orderId = event.params.orderId;

  console.log(`🚀 [CONSOLIDADO] Procesando ACTUALIZACIÓN de orden: ${orderId}`);

  await Promise.allSettled([
    onOrderStatusChangeLogic(beforeData, afterData, orderId),
    notifyDeliveryAssignmentLogic(beforeData, afterData, orderId),
    notifyStoreOnDeliveryAcceptanceLogic(beforeData, afterData, orderId),
    updateTelegramMessagesOnOrderChange(beforeData, afterData, orderId)
  ]);
});

/**
 * Cloud Function: Único disparador para CUALQUIER cambio en negocios
 */
exports.onBusinessWritten = onDocumentWritten("businesses/{businessId}", async (event) => {
  const businessId = event.params.businessId;
  const before = event.data.before ? event.data.before.data() : null;
  const after = event.data.after ? event.data.after.data() : null;

  if (!after) return; // Eliminación

  if (!before) {
    // Es una creación
    await emailServices.sendBusinessCreatedEmail(after);
  } else {
    // Es una actualización
    const loginChanged = after.lastLoginAt && (!before.lastLoginAt || !after.lastLoginAt.isEqual(before.lastLoginAt));
    const isNewRegistration = after.lastRegistrationAt && (!before.lastRegistrationAt || !after.lastRegistrationAt.isEqual(before.lastRegistrationAt));

    if (loginChanged && !isNewRegistration) {
      await emailServices.sendBusinessLoginEmail(after);
    }
  }
});

/**
 * Cloud Function: Push FCM de alta prioridad a la app Android de la tienda cuando entra
 * un mensaje nuevo de WhatsApp (escrito por el worker de Baileys en whatsappPending).
 * Se envía como mensaje solo-datos para que la app construya la notificación (con sonido,
 * agrupada por conversación y deduplicada contra el listener local de Firestore).
 */
exports.onWhatsAppPendingWritten = onDocumentWritten("businesses/{businessId}/whatsappPending/{docId}", async (event) => {
  const { businessId, docId } = event.params;
  const before = event.data.before ? event.data.before.data() : null;
  const after = event.data.after ? event.data.after.data() : null;
  if (!after) return;

  const beforeUnread = typeof before?.unreadCount === 'number' ? before.unreadCount : 0;
  const afterUnread = typeof after.unreadCount === 'number' ? after.unreadCount : 0;
  if (afterUnread <= beforeUnread) return;

  const history = Array.isArray(after.chatHistory) ? after.chatHistory : [];
  const lastIncoming = [...history].reverse().find((h) => h && h.fromMe !== true);
  if (!lastIncoming) return;

  const msgTs = Number(lastIncoming.timestampMillis || after.timestampMillis || 0);
  if (msgTs > 0 && Date.now() - msgTs > 120000) return; // ignorar históricos / sincronizaciones

  const mediaLabels = {
    image: '📷 Foto',
    video: '🎥 Video',
    audio: '🎤 Nota de voz',
    ptt: '🎤 Nota de voz',
    sticker: 'Sticker',
    document: `📄 ${lastIncoming.fileName || 'Documento'}`,
    location: '📍 Ubicación'
  };
  const rawText = String(lastIncoming.text || '').trim();
  const body = (rawText || mediaLabels[String(lastIncoming.mediaType || '').toLowerCase()] || '📎 Mensaje nuevo').slice(0, 300);
  const title = String(after.fuddiClientName || after.displayName || after.phone || 'Nuevo mensaje').trim();
  const msgId = String(lastIncoming.id || msgTs || Date.now());

  const dataPayload = {
    type: 'whatsapp_message',
    businessId: String(businessId),
    docId: String(docId),
    conversationId: String(after.id || docId),
    phone: String(after.phone || ''),
    messageKey: `${docId}_${msgId}`,
    title,
    body
  };
  const androidConfig = { priority: 'high', ttl: 120 * 1000 };

  const messaging = admin.messaging();
  let deliveredDirectly = false;
  try {
    const bizDoc = await admin.firestore().collection('businesses').doc(businessId).get();
    const bizData = bizDoc.exists ? (bizDoc.data() || {}) : {};
    const tokens = [...new Set(
      (Array.isArray(bizData.fcmTokens) ? bizData.fcmTokens : [])
        .filter((t) => typeof t === 'string' && t.trim().length > 0)
        .map((t) => t.trim())
    )];
    if (tokens.length > 0) {
      const multiRes = await messaging.sendEachForMulticast({ tokens, data: dataPayload, android: androidConfig });
      deliveredDirectly = multiRes.successCount > 0;
      console.log(`✅ [FCM WhatsApp] Push de mensaje enviado a ${tokens.length} dispositivos (éxitos: ${multiRes.successCount}) business=${businessId} doc=${docId}`);
    }
  } catch (err) {
    console.warn(`⚠️ [FCM WhatsApp] Error enviando a tokens directos para negocio ${businessId}:`, err.message);
  }

  if (!deliveredDirectly) {
    const topic = `store_${String(businessId).trim().replace(/[^a-zA-Z0-9-_.~%]/g, '_')}`;
    try {
      await messaging.send({ topic, data: dataPayload, android: androidConfig });
      console.log(`✅ [FCM WhatsApp] Push de mensaje enviado a topic ${topic}`);
    } catch (err) {
      console.warn(`⚠️ [FCM WhatsApp] Error enviando a topic ${topic}:`, err.message);
    }
  }
});

async function sendStoreFcmPushOnScheduledReminder(order, orderId, scheduledTime, customerName, previewItems) {
  const businessId = order.businessId || order.businessSnapshot?.id;
  if (!businessId) {
    console.warn(`[FCM Reminder] Orden ${orderId} no tiene businessId, omitiendo push.`);
    return;
  }

  const timeStr = scheduledTime || order.timing?.scheduledTime || 'Hora programada';
  const nameStr = customerName || order.customer?.name || 'Cliente';
  const totalAmount = typeof order.total === 'number' ? order.total.toFixed(2) : (order.total || '0.00');

  const finalTitle = '⏰ ¡Recordatorio de Pedido Programado!';
  const finalBody = `Entrega a las ${timeStr} • ${nameStr}${previewItems ? ` (${previewItems})` : ''} • Total: $${totalAmount}`;

  const dataPayload = {
    type: 'scheduled_reminder',
    businessId: String(businessId),
    orderId: String(orderId || ''),
    title: String(finalTitle),
    body: String(finalBody),
    message: String(finalBody),
    scheduledTime: String(timeStr),
    customerName: String(nameStr),
    status: String(order.status || 'pending')
  };

  const androidConfig = {
    priority: 'high',
    ttl: 1800 * 1000,
    notification: {
      channelId: 'fuddi_tienda_reminders_channel',
      sound: 'default',
      priority: 'max',
      defaultVibrateTimings: true,
      defaultSound: true,
      visibility: 'public',
      tag: `reminder_${orderId}`
    }
  };

  const messaging = admin.messaging();
  let deliveredDirectly = false;

  // 1. Enviar directamente a los tokens únicos registrados en la tienda
  try {
    const bizDoc = await admin.firestore().collection('businesses').doc(businessId).get();
    if (bizDoc.exists) {
      const bizData = bizDoc.data() || {};
      const rawTokens = Array.isArray(bizData.fcmTokens)
        ? bizData.fcmTokens.filter(t => typeof t === 'string' && t.trim().length > 0).map(t => t.trim())
        : [];
      const tokens = [...new Set(rawTokens)];

      if (tokens.length > 0) {
        const multiRes = await messaging.sendEachForMulticast({
          tokens,
          notification: {
            title: finalTitle,
            body: finalBody
          },
          data: dataPayload,
          android: androidConfig
        });
        if (multiRes.successCount > 0) {
          deliveredDirectly = true;
        }
        console.log(`✅ [FCM Reminder] Push directo de recordatorio enviado a ${tokens.length} dispositivos para orden ${orderId} (éxitos: ${multiRes.successCount})`);
      }
    }
  } catch (err) {
    console.warn(`⚠️ [FCM Reminder] Error enviando a tokens directos para negocio ${businessId}:`, err.message);
  }

  // 2. Fallback al topic de la tienda únicamente si no se entregó por token directo
  if (!deliveredDirectly) {
    const topic = `store_${sanitizeTopicName(businessId)}`;
    try {
      const topicRes = await messaging.send({
        topic,
        notification: {
          title: finalTitle,
          body: finalBody
        },
        data: dataPayload,
        android: androidConfig
      });
      console.log(`✅ [FCM Reminder] Push de recordatorio enviado a topic fallback ${topic} para orden ${orderId}:`, topicRes);
    } catch (err) {
      console.warn(`⚠️ [FCM Reminder] Error enviando a topic ${topic}:`, err.message);
    }
  }
}

/**
 * Cloud Function: Recordatorios programados
 */
exports.sendScheduledOrderReminders = onSchedule({
  schedule: "*/5 * * * *",
  timeZone: "America/Guayaquil",
  retryCount: 0
}, async (event) => {
  console.log('⏰ Verificando órdenes programadas para recordatorios...');
  try {
    const ordersSnapshot = await admin.firestore()
      .collection('orders')
      .where('timing.type', '==', 'scheduled')
      .where('status', 'in', ['pending', 'confirmed', 'preparing'])
      .get();

    for (const orderDoc of ordersSnapshot.docs) {
      const order = orderDoc.data();
      const orderId = orderDoc.id;

      if (order.reminderSent) continue;

      // Si la orden ya fue entregada o cancelada, no enviar recordatorio
      if (['delivered', 'cancelled'].includes(order.status)) {
        await orderDoc.ref.update({
          reminderSent: true,
          reminderSkipped: 'order_already_' + order.status
        });
        continue;
      }

      const scheduledDate = order.timing?.scheduledDate;
      const scheduledTime = order.timing?.scheduledTime;
      if (!scheduledDate || !scheduledTime) continue;

      // 1. Extraer año, mes y día en la zona horaria de Ecuador (America/Guayaquil, UTC-5)
      let year, month, day;
      if (typeof scheduledDate === 'string') {
        const dateMatch = scheduledDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (dateMatch) {
          year = parseInt(dateMatch[1], 10);
          month = parseInt(dateMatch[2], 10);
          day = parseInt(dateMatch[3], 10);
        } else {
          const parsed = new Date(scheduledDate);
          if (isNaN(parsed.getTime())) continue;
          const ecStr = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Guayaquil',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
          }).format(parsed);
          [year, month, day] = ecStr.split('-').map(Number);
        }
      } else {
        let dateObj;
        if (scheduledDate.seconds || scheduledDate._seconds) {
          const seconds = scheduledDate.seconds || scheduledDate._seconds;
          dateObj = new Date(seconds * 1000);
        } else if (scheduledDate instanceof Date) {
          dateObj = scheduledDate;
        } else if (scheduledDate.toDate && typeof scheduledDate.toDate === 'function') {
          dateObj = scheduledDate.toDate();
        } else {
          continue;
        }

        if (isNaN(dateObj.getTime())) continue;

        const ecStr = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'America/Guayaquil',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit'
        }).format(dateObj);
        [year, month, day] = ecStr.split('-').map(Number);
      }

      if (!year || !month || !day) continue;

      // 2. Parsear la hora programada (soporta formato 24h y 12h AM/PM)
      const timeParts = scheduledTime.match(/(\d+):(\d+)\s*(AM|PM)?/i);
      if (!timeParts) continue;

      let hours = parseInt(timeParts[1], 10);
      const minutes = parseInt(timeParts[2], 10);
      const meridiem = timeParts[3];

      if (meridiem) {
        if (meridiem.toUpperCase() === 'PM' && hours !== 12) hours += 12;
        else if (meridiem.toUpperCase() === 'AM' && hours === 12) hours = 0;
      }

      // 3. Timestamp exacto de entrega (Ecuador es UTC-5 todo el año, sin horario de verano)
      const deliveryEpoch = Date.UTC(year, month - 1, day, hours + 5, minutes, 0, 0);
      const nowEpoch = Date.now();
      const diffMinutes = (deliveryEpoch - nowEpoch) / (60 * 1000);

      // Si la fecha y hora de entrega ya pasaron (ej. orden de ayer o de horas anteriores):
      // Nunca enviar recordatorio y marcar como omitida para no volver a consultarla
      if (diffMinutes < 0) {
        if (diffMinutes < -15) {
          await orderDoc.ref.update({
            reminderSent: true,
            reminderSkipped: 'past_delivery'
          });
        }
        continue;
      }

      // Solo enviar recordatorio si faltan entre 25 y 35 minutos para la entrega
      if (diffMinutes >= 25 && diffMinutes <= 35) {
        console.log(`📧 Enviando recordatorio para orden ${orderId} (faltan ~${Math.round(diffMinutes)} min)`);

        // Recopilar datos
        let businessEmail = 'info@fuddi.shop';
        let recipients = [];

        if (order.businessId) {
          const businessDoc = await admin.firestore().collection('businesses').doc(order.businessId).get();
          if (businessDoc.exists) {
            const businessData = businessDoc.data();
            businessEmail = businessData.email || businessEmail;
            if (businessEmail) recipients.push(businessEmail);

            const adminEmails = await getBusinessAdminEmails(order.businessId);
            adminEmails.forEach(email => {
              if (!recipients.includes(email)) recipients.push(email);
            });
          }
        }
        if (recipients.length === 0) recipients.push(businessEmail);

        // Datos cliente
        let customerName = order.customer?.name || 'Cliente no especificado';
        let customerPhone = order.customer?.phone || 'No registrado';
        try {
          if (order.customer?.id) {
            const clientDoc = await admin.firestore().collection('clients').doc(order.customer.id).get();
            if (clientDoc.exists) {
              customerName = clientDoc.data().nombres || customerName;
              customerPhone = clientDoc.data().celular || customerPhone;
            }
          }
        } catch (e) { }

        // HTML products
        let productsHtml = '<ul style="padding-left:20px;">';
        let previewItems = [];
        if (Array.isArray(order.items)) {
          order.items.forEach(item => {
            productsHtml += `<li style="margin-bottom:8px;"><strong>${item.name}</strong> (${item.quantity})</li>`;
            previewItems.push(`x${item.quantity} ${item.name}`);
          });
        }
        productsHtml += '</ul>';

        const scheduledDateStr = new Date(deliveryEpoch).toLocaleDateString('es-EC', { timeZone: 'America/Guayaquil', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
        const deliveryInfo = order.delivery?.type === 'delivery' ? (order.delivery?.references || '') : 'Retiro en tienda';

        await emailServices.sendReminderEmail(
          order, orderId, recipients, scheduledTime, scheduledDateStr, customerName, customerPhone, deliveryInfo, previewItems.join(', '), productsHtml
        );

        // Recordatorio por Telegram a la Tienda
        if (order.businessId) {
          try {
            const businessDoc = await admin.firestore().collection('businesses').doc(order.businessId).get();
            if (businessDoc.exists) {
              const businessData = businessDoc.data();
              // Usar un nuevo método que definiremos en telegramServices
              if (typeof telegramServices.sendBusinessReminderNotification === 'function') {
                await telegramServices.sendBusinessReminderNotification(businessData, order, orderId);
              } else {
                // Fallback si el método aún no está definido, usar el estándar con la clave 'store_reminder'
                await telegramServices.sendBusinessTelegramNotification(businessData, order, orderId, 'store_reminder');
              }
            }
          } catch (telError) {
            console.error(`❌ Error enviando recordatorio por Telegram para orden ${orderId}:`, telError);
          }
        }

        // Recordatorio por FCM Push a la App Android Tienda
        try {
          await sendStoreFcmPushOnScheduledReminder(
            order,
            orderId,
            scheduledTime,
            customerName,
            previewItems.join(', ')
          );
        } catch (fcmError) {
          console.error(`❌ Error enviando recordatorio por FCM a la tienda para orden ${orderId}:`, fcmError);
        }

        await orderDoc.ref.update({
          reminderSent: true,
          reminderSentAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    }
  } catch (error) {
    console.error('❌ Error en sendScheduledOrderReminders:', error);
  }
});

/**
 * Cloud Function: Resumen diario
 */
exports.sendDailyOrderSummary = onSchedule({
  schedule: "0 7 * * *",
  timeZone: "America/Guayaquil",
  retryCount: 0
}, async (event) => {
  console.log('📊 Iniciando envío de resumen diario de órdenes programadas (7 AM)...');
  try {
    const nowUtc = new Date();
    // Ecuador es UTC-5 todo el año (America/Guayaquil)
    const ecDateStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Guayaquil',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(nowUtc);
    const [year, month, day] = ecDateStr.split('-').map(Number);

    // En Ecuador (UTC-5), el inicio del día (00:00:00) corresponde a las 05:00:00 UTC de esa misma fecha
    const startOfDay = new Date(Date.UTC(year, month - 1, day, 5, 0, 0, 0));
    // Y el fin del día (23:59:59.999) corresponde a las 04:59:59.999 UTC del día siguiente
    const endOfDay = new Date(Date.UTC(year, month - 1, day + 1, 4, 59, 59, 999));
    const startSeconds = Math.floor(startOfDay.getTime() / 1000);
    const endSeconds = Math.floor(endOfDay.getTime() / 1000);

    const todayFormatted = nowUtc.toLocaleDateString('es-EC', { timeZone: 'America/Guayaquil', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    const previewDateStr = nowUtc.toLocaleDateString('es-EC', { timeZone: 'America/Guayaquil', day: 'numeric', month: 'long' });

    const businessesSnapshot = await admin.firestore().collection('businesses').get();

    for (const businessDoc of businessesSnapshot.docs) {
      const business = businessDoc.data();
      const businessId = businessDoc.id;
      const businessEmail = business.email;

      let recipients = [];
      if (businessEmail) recipients.push(businessEmail);
      const adminEmails = await getBusinessAdminEmails(businessId);
      adminEmails.forEach(email => { if (!recipients.includes(email)) recipients.push(email); });

      if (recipients.length === 0 || business.isHidden) continue;

      const ordersSnapshot = await admin.firestore().collection('orders')
        .where('businessId', '==', businessId)
        .where('timing.type', '==', 'scheduled')
        .get();

      const todayOrders = [];
      for (const orderDoc of ordersSnapshot.docs) {
        const order = orderDoc.data();
        // Omitir órdenes canceladas, rechazadas o en borrador
        if (order.status === 'cancelled' || order.status === 'borrador' || order.status === 'rechazado') {
          continue;
        }

        const scheduledDate = order.timing?.scheduledDate;
        if (!scheduledDate) continue;
        const orderSeconds = typeof scheduledDate === 'string'
          ? (/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate.trim())
            ? Math.floor(new Date(`${scheduledDate.trim()}T17:00:00Z`).getTime() / 1000)
            : Math.floor(new Date(scheduledDate).getTime() / 1000))
          : (scheduledDate.seconds ?? scheduledDate._seconds ?? (typeof scheduledDate.toDate === 'function' ? Math.floor(scheduledDate.toDate().getTime() / 1000) : undefined));

        if (orderSeconds && orderSeconds >= startSeconds && orderSeconds <= endSeconds) {
          // Procesar datos (Customer name, items summary...) - Simplificado para brevedad
          let customerName = order.customer?.name || 'Cliente';
          let itemsSummary = (order.items || []).map(i => `${i.quantity} ${i.name}`).join(', ');

          todayOrders.push({
            id: orderDoc.id,
            scheduledTime: order.timing?.scheduledTime || '00:00',
            customerName,
            itemsSummary,
            total: order.total || 0,
            deliveryType: order.delivery?.type || 'pickup'
          });
        }
      }

      if (todayOrders.length > 0) {
        todayOrders.sort((a, b) => a.scheduledTime.localeCompare(b.scheduledTime));
        await emailServices.sendDailySummaryEmail(business, todayOrders, recipients, todayFormatted, previewDateStr);
      }
    }
  } catch (error) {
    console.error('❌ Error en sendDailyOrderSummary:', error);
  }
});

/**
 * Cloud Function: Recordatorio de Check-in Diario para Negocios
 * Se ejecuta cada 5 minutos para verificar qué negocios deben recibir la confirmación de apertura hoy.
 */
exports.sendDailyCheckInReminders = onSchedule({
  schedule: "*/5 * * * *",
  timeZone: "America/Guayaquil",
  retryCount: 0
}, async (event) => {
  console.log('☀️ [CRON] Verificando Check-in Diario para negocios...');
  try {
    const nowUtc = new Date();
    const nowEcuador = new Date(nowUtc.getTime() - (5 * 60 * 60 * 1000));
    
    const year = nowEcuador.getUTCFullYear();
    const month = String(nowEcuador.getUTCMonth() + 1).padStart(2, '0');
    const day = String(nowEcuador.getUTCDate()).padStart(2, '0');
    const dateStr = `${year}-${month}-${day}`;

    const dayNamesEn = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const dayNamesEs = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    const currentDayEn = dayNamesEn[nowEcuador.getUTCDay()];
    const currentDayEs = dayNamesEs[nowEcuador.getUTCDay()];

    const snapshot = await admin.firestore()
      .collection('businesses')
      .where('requireDailyCheckIn', '==', true)
      .get();

    if (snapshot.empty) {
      console.log('ℹ️ [Check-in] No hay negocios configurados con requireDailyCheckIn');
      return;
    }

    let appUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://fuddi.app';
    try {
      const settingsDoc = await admin.firestore().collection('settings').doc('general').get();
      if (settingsDoc.exists && settingsDoc.data().appUrl) {
        appUrl = settingsDoc.data().appUrl;
      }
    } catch (e) {}

    const cleanAppUrl = appUrl.replace(/\/$/, '');

    for (const doc of snapshot.docs) {
      const business = doc.data();
      const businessId = doc.id;

      if (business.isActive === false) continue;

      const checkInState = business.dailyCheckInState;
      if (checkInState?.date === dateStr && (checkInState?.lastNotificationSentDate === dateStr || checkInState?.status === 'open' || checkInState?.status === 'closed')) {
        continue;
      }
      if (checkInState?.lastNotificationSentDate === dateStr) {
        continue;
      }

      const scheduleKeys = Object.keys(business.schedule || {});
      const todayKey = scheduleKeys.find(k => {
        const lower = k.toLowerCase();
        return lower === currentDayEn || lower === currentDayEs;
      });

      const todaySchedule = todayKey ? business.schedule[todayKey] : null;
      if (!todaySchedule || !todaySchedule.isOpen || !todaySchedule.open) {
        continue;
      }

      const openTimeClean = String(todaySchedule.open).trim();
      const parts = openTimeClean.split(':');
      if (parts.length < 2) continue;

      const openH = parseInt(parts[0], 10);
      const openM = parseInt(parts[1], 10);
      if (isNaN(openH) || isNaN(openM)) continue;

      const openMinutes = openH * 60 + openM;
      const currentMinutes = nowEcuador.getUTCHours() * 60 + nowEcuador.getUTCMinutes();
      const minsUntilOpening = openMinutes - currentMinutes;

      if (minsUntilOpening > 15) {
        continue;
      }

      console.log(`🚀 [Check-in] Enviando notificación a: ${business.name || businessId} (Hora apertura: ${todaySchedule.open})`);

      const openPayload = `${businessId}:${dateStr}:open`;
      const closePayload = `${businessId}:${dateStr}:close`;
      const openToken = Buffer.from(openPayload).toString('base64url');
      const closeToken = Buffer.from(closePayload).toString('base64url');

      const openUrl = `${cleanAppUrl}/api/store/check-in?businessId=${businessId}&action=open&date=${dateStr}&token=${openToken}`;
      const closeUrl = `${cleanAppUrl}/api/store/check-in?businessId=${businessId}&action=close&date=${dateStr}&token=${closeToken}`;

      const openingTime = todaySchedule.open;
      const storeName = business.name || 'tu tienda';

      let formattedDateStr = `Hoy ${dateStr}`;
      if (dateStr) {
        const parts = dateStr.split('-');
        if (parts.length === 3) {
          const dObj = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
          const days = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
          const months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
          formattedDateStr = `Hoy ${days[dObj.getDay()]} ${dObj.getDate()} de ${months[dObj.getMonth()]}`;
        }
      }

      const openingLabel = openingTime ? `abres de las ${openingTime}` : 'abres hoy';
      const subject = `☀️ ${storeName}, ¿Listo para abrir?`;
      const bodyText = `${formattedDateStr} ${openingLabel}, confirma tu apertura para empezar a recibir pedidos!`;

      // 1. Enviar Telegram (solo si está habilitado en configuración)
      const telegramEnabled = business.notificationSettings?.telegramEnabled !== false;
      const telegramDailyCheckIn = business.notificationSettings?.telegramDailyCheckIn !== false;

      const chatIds = new Set();
      if (telegramEnabled && telegramDailyCheckIn) {
        if (business.telegramChatIds && Array.isArray(business.telegramChatIds)) {
          business.telegramChatIds.forEach(id => id && chatIds.add(id));
        }
        if (business.telegramChatId) {
          chatIds.add(business.telegramChatId);
        }
      }

      if (chatIds.size > 0) {
        const messageText = `☀️ *${storeName}, ¿Listo para abrir?*\n\n${bodyText}`;
        const replyMarkup = {
          inline_keyboard: [
            [
              { text: '🟢 Abrir Tienda', callback_data: `checkin_open|${businessId}|${dateStr}` },
              { text: '🔴 Mantener Cerrada', callback_data: `checkin_close|${businessId}|${dateStr}` }
            ]
          ]
        };

        for (const chatId of Array.from(chatIds)) {
          try {
            await telegramServices.sendStoreTelegramMessage(chatId, messageText, replyMarkup);
            console.log(`✅ [Check-in Telegram] Enviado exitosamente a chat ${chatId}`);
          } catch (telErr) {
            console.error(`❌ [Check-in Telegram] Error al enviar a chat ${chatId}:`, telErr);
          }
        }
      } else {
        console.log(`ℹ️ [Check-in Telegram] Negocio ${business.name || businessId} no tiene chats de Telegram vinculados.`);
      }

      // 2. Enviar Email
      const emails = new Set();
      if (business.email) emails.add(business.email.trim().toLowerCase());
      const adminEmails = await getBusinessAdminEmails(businessId);
      adminEmails.forEach(e => e && emails.add(e.trim().toLowerCase()));

      const recipientList = Array.from(emails).filter(Boolean);
      if (recipientList.length > 0) {
        try {
          const htmlContent = `
            <!DOCTYPE html>
            <html>
            <head><meta charset="utf-8"></head>
            <body style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background-color: #f4f6f9; color: #1e293b; margin: 0; padding: 20px;">
              <div style="max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 20px; padding: 32px; border: 1px solid #e2e8f0; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
                <div style="display: inline-block; background: #e0e7ff; color: #3730a3; font-weight: bold; font-size: 12px; padding: 4px 12px; border-radius: 9999px; text-transform: uppercase; margin-bottom: 16px;">Check-in Diario • ${dateStr}</div>
                <h1 style="font-size: 24px; font-weight: 900; margin: 0 0 12px 0; color: #0f172a;">☀️ ${storeName}, ¿Listo para abrir?</h1>
                <p style="font-size: 15px; color: #475569; line-height: 1.6; margin: 0 0 24px 0;">${bodyText}</p>
                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="margin: 24px 0;">
                  <tr>
                    <td align="center" style="padding-right: 8px;">
                      <a href="${openUrl}" style="background:#10b981; color:#ffffff; padding:14px 24px; border-radius:12px; font-weight:bold; text-decoration:none; display:inline-block; width:80%;">🟢 Abrir Tienda</a>
                    </td>
                    <td align="center" style="padding-left: 8px;">
                      <a href="${closeUrl}" style="background:#ef4444; color:#ffffff; padding:14px 24px; border-radius:12px; font-weight:bold; text-decoration:none; display:inline-block; width:80%;">🔴 Mantener Cerrada</a>
                    </td>
                  </tr>
                </table>
                <p style="font-size:13px; color:#94a3b8;">Si no confirmas la apertura, tu tienda permanecerá cerrada para proteger la atención a tus clientes.</p>
                <div style="font-size: 12px; color: #94a3b8; text-align: center; margin-top: 32px; border-top: 1px solid #f1f5f9; padding-top: 16px;">Fuddi • Sistema de Check-in Diario para Negocios</div>
              </div>
            </body>
            </html>
          `;

          await emailServices.transporter.sendMail({
            from: 'notificaciones@fuddi.shop',
            to: recipientList.join(', '),
            subject: subject,
            html: htmlContent
          });
          console.log(`✅ [Check-in Email] Enviado exitosamente a ${recipientList.join(', ')}`);
        } catch (emailErr) {
          console.error(`❌ [Check-in Email] Error al enviar email para ${businessId}:`, emailErr);
        }
      }

      const newCheckInState = {
        date: dateStr,
        status: (checkInState?.date === dateStr ? checkInState.status : 'pending'),
        lastNotificationSentDate: dateStr,
        updatedAt: new Date().toISOString()
      };

      await doc.ref.update({
        dailyCheckInState: newCheckInState,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
  } catch (error) {
    console.error('❌ Error en sendDailyCheckInReminders:', error);
  }
});

// Exports para Telegram y Hooks
exports.telegramWebhook = onRequest(telegramServices.handleStoreWebhook);
exports.telegramDeliveryWebhook = onRequest(telegramServices.handleDeliveryWebhook);
exports.telegramCustomerWebhook = onRequest(telegramServices.handleCustomerWebhook);
exports.telegramAdminWebhook = onRequest(telegramServices.handleAdminWebhook);
exports.handleDeliveryOrderAction = onRequest(deliveryServices.handleDeliveryOrderAction);

/**
 * Cloud Function: Enviar broadcast a todos los clientes por Telegram
 * Requiere autenticación del usuario (acceso al panel admin ya está protegido)
 */
exports.sendTelegramBroadcast = onRequest((req, res) => {
  cors(req, res, async () => {
    // Solo permitir POST
    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
      // Validar autenticación del usuario
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'No autorizado' });
      }

      const token = authHeader.substring(7);
      let decodedToken;
      try {
        decodedToken = await admin.auth().verifyIdToken(token);
      } catch (error) {
        console.error('❌ Error validando token:', error.message);
        return res.status(401).json({ error: 'Token inválido o expirado' });
      }

      // Obtener el UID del usuario
      const uid = decodedToken.uid;
      const email = decodedToken.email || 'unknown';

      // Obtener el mensaje del body
      const { message } = req.body;
      if (!message || typeof message !== 'string' || message.trim().length === 0) {
        return res.status(400).json({ error: 'Mensaje requerido' });
      }

      console.log(`📢 [API Broadcast] Usuario autenticado ${email} (${uid}) iniciando broadcast`);

      // Enviar el broadcast
      const result = await telegramServices.sendBroadcastToCustomers(message);

      return res.status(200).json({
        success: result.success,
        message: result.message || result.error,
        stats: {
          total: result.total,
          successful: result.successful,
          failed: result.failed
        },
        errors: result.errors || []
      });

    } catch (error) {
      console.error('❌ Error en sendTelegramBroadcast:', error);
      return res.status(500).json({
        error: 'Error interno en el servidor',
        message: error.message
      });
    }
  });
});

/**
 * Cloud Function: Procesar broadcasts programados
 */
exports.processScheduledBroadcasts = onSchedule("every 5 minutes", async (event) => {
  console.log('⏰ [CRON] Procesando broadcasts de Telegram programados...');
  const now = new Date();

  try {
    const db = admin.firestore();
    const broadcastsRef = db.collection('telegramBroadcasts');
    
    const pendingSnapshot = await broadcastsRef
      .where('status', '==', 'pending')
      .get();

    if (pendingSnapshot.empty) {
      console.log('✅ [CRON] No hay broadcasts pendientes para procesar en este momento.');
      return;
    }

    const docsToProcess = pendingSnapshot.docs.filter(doc => {
      const data = doc.data();
      if (!data.scheduledAt) return false;
      return new Date(data.scheduledAt) <= now;
    });

    if (docsToProcess.length === 0) {
      console.log('✅ [CRON] Hay broadcasts pendientes, pero ninguno está programado para enviarse todavía.');
      return;
    }

    console.log(`🚀 [CRON] Encontrados ${docsToProcess.length} broadcasts listos para procesar.`);

    for (const doc of docsToProcess) {
      const data = doc.data();
      console.log(`📤 Procesando broadcast ${doc.id} programado para ${data.scheduledAt}`);
      
      const message = data.message;
      const button = data.button;

      // Usar la lógica existente para enviar
      const result = await telegramServices.sendBroadcastToCustomers(message, button);

      // Actualizar el documento
      await doc.ref.update({
        status: 'completed',
        totalRecipients: result.total || 0,
        successful: result.successful || 0,
        failed: result.failed || 0,
        errors: result.errors || [],
        completedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      console.log(`✅ Broadcast ${doc.id} completado.`);
    }

  } catch (error) {
    console.error('❌ [CRON] Error procesando broadcasts programados:', error);
  }
});

/**
 * Cloud Function: Enviar resumen de cobros al repartidor por Telegram
 * Se ejecuta cada 5 minutos y evalúa si para cada tienda ya transcurrieron
 * 15 minutos desde su hora de cierre del día de hoy.
 */
exports.sendDailyDeliveryClosureReports = onSchedule({
  schedule: "*/5 * * * *",
  timeZone: "America/Guayaquil",
  retryCount: 0,
  memory: "512MiB",
  timeoutSeconds: 180
}, async (event) => {
  console.log('⏰ [Delivery Cierre] Verificando cierres de tiendas para notificar a repartidores...');
  try {
    const db = admin.firestore();
    const now = new Date();
    // Ecuador es UTC-5 fijo todo el año (America/Guayaquil); evita el bug hour12:false -> 24 a medianoche
    const nowEcuador = new Date(now.getTime() - (5 * 60 * 60 * 1000));
    const ecYear = nowEcuador.getUTCFullYear();
    const ecMonthIdx = nowEcuador.getUTCMonth();
    const ecDay = nowEcuador.getUTCDate();
    const ecHour = nowEcuador.getUTCHours();
    const ecMinute = nowEcuador.getUTCMinutes();

    const todayDateStr = `${ecYear}-${String(ecMonthIdx + 1).padStart(2, '0')}-${String(ecDay).padStart(2, '0')}`;
    const currentMinutes = ecHour * 60 + ecMinute;

    const dayNamesEn = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const dayNamesEs = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    const ecDayIndex = nowEcuador.getUTCDay();
    const currentDayEn = dayNamesEn[ecDayIndex];
    const currentDayEs = dayNamesEs[ecDayIndex];
    const currentDayEsClean = currentDayEs.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    const businessesSnap = await db.collection('businesses').get();
    const eligibleBusinesses = [];

    for (const bizDoc of businessesSnap.docs) {
      const business = bizDoc.data();
      const businessId = bizDoc.id;

      if (business.isActive === false) continue;
      if (!business.schedule) continue;

      // Buscar horario de hoy
      const scheduleKeys = Object.keys(business.schedule);
      const todayKey = scheduleKeys.find(k => {
        const lower = k.toLowerCase().trim();
        const clean = lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        return lower === currentDayEn || lower === currentDayEs || clean === currentDayEsClean;
      });

      const todaySchedule = todayKey ? business.schedule[todayKey] : null;
      if (!todaySchedule || !todaySchedule.isOpen || !todaySchedule.close) continue;

      // Extraer hora de cierre (ej. "22:00", "23:30")
      const cleanTime = String(todaySchedule.close).trim().split(' ')[0];
      const parts = cleanTime.split(':');
      if (parts.length < 2) continue;
      const closeH = parseInt(parts[0], 10);
      const closeM = parseInt(parts[1], 10);
      if (isNaN(closeH) || isNaN(closeM)) continue;

      const closeMinutes = closeH * 60 + closeM;
      const targetMinutes = closeMinutes + 15;

      // Evaluar si estamos dentro de la ventana de 15 a 60 minutos tras la hora de cierre (targetMinutes .. targetMinutes + 45)
      if (currentMinutes < targetMinutes || currentMinutes > targetMinutes + 45) {
        continue;
      }

      // Evitar envíos duplicados en el mismo día
      const closureDocRef = db.collection('dailyDeliveryClosures').doc(`${businessId}_${todayDateStr}`);
      const closureDoc = await closureDocRef.get();
      if (closureDoc.exists) {
        continue;
      }

      eligibleBusinesses.push({ businessId, business, todaySchedule, closureDocRef });
    }

    if (eligibleBusinesses.length === 0) {
      return;
    }

    // Rango UTC correspondiente al día actual en Ecuador (00:00:00 - 23:59:59.999 UTC-5)
    const startOfTodayUtc = new Date(Date.UTC(ecYear, ecMonthIdx, ecDay, 5, 0, 0, 0));
    const endOfTodayUtc = new Date(Date.UTC(ecYear, ecMonthIdx, ecDay + 1, 4, 59, 59, 999));
    const startTs = admin.firestore.Timestamp.fromDate(startOfTodayUtc);
    const endTs = admin.firestore.Timestamp.fromDate(endOfTodayUtc);

    // Consultas acotadas al día de hoy (campo único, auto-indexadas en Firestore) para evitar descargar todo el historial
    const ordersRef = db.collection('orders');
    const [createdTodaySnap, scheduledStrSnap, scheduledTsSnap] = await Promise.all([
      ordersRef.where('createdAt', '>=', startTs).where('createdAt', '<=', endTs).get(),
      ordersRef.where('timing.scheduledDate', '>=', todayDateStr).where('timing.scheduledDate', '<=', `${todayDateStr}\uf8ff`).get(),
      ordersRef.where('timing.scheduledDate', '>=', startTs).where('timing.scheduledDate', '<=', endTs).get()
    ]);

    const todayCandidateOrders = new Map();
    for (const snap of [createdTodaySnap, scheduledStrSnap, scheduledTsSnap]) {
      for (const orderDoc of snap.docs) {
        if (!todayCandidateOrders.has(orderDoc.id)) {
          todayCandidateOrders.set(orderDoc.id, { id: orderDoc.id, ...orderDoc.data() });
        }
      }
    }

    // Helper para formatear valores numéricos
    const formatMoney = (val) => {
      const absVal = Math.abs(val || 0);
      if (Number.isInteger(absVal) || absVal % 1 === 0) {
        return absVal.toString();
      }
      return absVal.toFixed(2);
    };

    const getEffectiveOrderTotal = (o) => {
      if (!o) return 0;
      const itemsSubtotal = Array.isArray(o.items)
        ? o.items.reduce((sum, item) => sum + ((item.price ?? item.product?.price ?? 0) * (item.quantity || 1)), 0)
        : 0;
      const subtotal = (typeof o.subtotal === 'number' && o.subtotal > 0) ? o.subtotal : itemsSubtotal;
      const deliveryFee = o.delivery?.deliveryCost ?? 0;
      const creditUsed = Number(o.creditUsed ?? o.payment?.creditsAmount ?? 0);
      const grossTotal = subtotal + deliveryFee;
      if (creditUsed > 0 && Math.abs((o.total ?? 0) - grossTotal) < 0.02) {
        return Math.max(0, (o.total ?? 0) - creditUsed);
      }
      return o.total ?? 0;
    };

    const ecDateFormatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Guayaquil',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });

    for (const { businessId, business, todaySchedule, closureDocRef } of eligibleBusinesses) {
      const businessName = business.name || 'Tienda';

      // Lock atómico ANTES de enviar cualquier mensaje para evitar duplicados por concurrencia o fallos
      try {
        await closureDocRef.create({
          businessId: businessId,
          businessName: businessName,
          date: todayDateStr,
          status: 'processing',
          startedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      } catch (lockErr) {
        if (lockErr?.code === 6 || lockErr?.code === 'already-exists') {
          console.log(`ℹ️ [Delivery Cierre] Cierre ya bloqueado/procesado para "${businessName}" (${businessId}), omitiendo.`);
          continue;
        }
        throw lockErr;
      }

      console.log(`🛵 [Delivery Cierre] Procesando cierre para "${businessName}" (${businessId}). Horario cierre: ${todaySchedule.close}`);

      const todayOrders = [];
      for (const o of todayCandidateOrders.values()) {
        if (o.businessId !== businessId) continue;
        if (o.delivery?.type !== 'delivery') continue;
        if (o.status === 'cancelled' || o.status === 'borrador') continue;
        if (!o.delivery?.assignedDelivery) continue;

        // Comprobar si corresponde a la fecha de hoy
        let orderDate;
        if (o.timing?.scheduledDate) {
          const sDate = o.timing.scheduledDate;
          if (typeof sDate === 'string') {
            const m = sDate.match(/^(\d{4}-\d{2}-\d{2})/);
            if (m) {
              if (m[1] === todayDateStr) {
                todayOrders.push(o);
              }
              continue;
            }
            orderDate = new Date(sDate);
          } else if (sDate.seconds || sDate._seconds) {
            orderDate = new Date((sDate.seconds || sDate._seconds) * 1000);
          } else if (typeof sDate.toDate === 'function') {
            orderDate = sDate.toDate();
          } else if (sDate instanceof Date) {
            orderDate = sDate;
          }
        } else if (o.createdAt) {
          if (o.createdAt.seconds || o.createdAt._seconds) {
            orderDate = new Date((o.createdAt.seconds || o.createdAt._seconds) * 1000);
          } else if (typeof o.createdAt.toDate === 'function') {
            orderDate = o.createdAt.toDate();
          } else if (o.createdAt instanceof Date) {
            orderDate = o.createdAt;
          } else if (typeof o.createdAt === 'string') {
            orderDate = new Date(o.createdAt);
          }
        }

        if (orderDate && !isNaN(orderDate.getTime())) {
          if (ecDateFormatter.format(orderDate) === todayDateStr) {
            todayOrders.push(o);
          }
        }
      }

      // Agrupar pedidos por repartidor asignado
      const ordersByDriver = {};
      todayOrders.forEach(o => {
        const driverId = o.delivery.assignedDelivery;
        if (!ordersByDriver[driverId]) {
          ordersByDriver[driverId] = [];
        }
        ordersByDriver[driverId].push(o);
      });

      // Determinar si se debe notificar a la tienda por Telegram
      const shouldNotifyStore =
        business.notificationSettings?.telegramEnabled !== false &&
        business.notificationSettings?.telegramDailyClosure !== false;
      const storeChatIds = new Set();
      if (shouldNotifyStore) {
        if (Array.isArray(business.telegramChatIds)) {
          business.telegramChatIds.forEach(id => { if (id) storeChatIds.add(String(id)); });
        }
        if (business.telegramChatId) {
          storeChatIds.add(String(business.telegramChatId));
        }
      }

      let sentCount = 0;
      let storeSentCount = 0;

      for (const [driverId, driverOrders] of Object.entries(ordersByDriver)) {
        try {
          const driverDoc = await db.collection('deliveries').doc(driverId).get();
          const driverData = driverDoc.exists ? driverDoc.data() : {};
          const driverName = driverData.nombres || driverData.name || `Repartidor (${driverId.substring(0, 6)})`;
          const telegramChatId = driverData.telegramChatId;

          let cashCollected = 0;
          let feeEarned = 0;
          const count = driverOrders.length;

          driverOrders.forEach(o => {
            const method = o.payment?.method || 'cash';
            const total = getEffectiveOrderTotal(o);
            const deliveryCost = o.delivery?.deliveryCost || 0;
            feeEarned += deliveryCost;

            if (method === 'cash') {
              cashCollected += total;
            } else if (method === 'mixed') {
              cashCollected += (o.payment?.cashAmount || 0);
            }
          });

          const difference = cashCollected - feeEarned;
          const entregasLabel = count === 1 ? '1 entrega' : `${count} entregas`;
          const diffLabel = cashCollected >= feeEarned ? '<b>Diferencia a entregar:</b>' : '<b>Diferencia a recibir:</b>';

          let message = `🛵 <b>Cierre de Caja - ${businessName}</b>\n` +
            `Repartidor: <b>${driverName}</b>\n\n` +
            `Valor cobrado en efectivo: $${formatMoney(cashCollected)}\n` +
            `Delivery (${entregasLabel}): $${formatMoney(feeEarned)}\n\n` +
            `${diffLabel} $${formatMoney(difference)}\n`;

          const cashOrders = driverOrders.filter(o => {
            const method = o.payment?.method || 'cash';
            if (method === 'cash') return true;
            if (method === 'mixed' && (o.payment?.cashAmount || 0) > 0) return true;
            return false;
          });

          if (cashOrders.length > 0) {
            message += `\n<b>Efectivo</b>\n`;
            cashOrders.forEach(o => {
              const amount = o.payment?.method === 'mixed' ? (o.payment?.cashAmount || 0) : getEffectiveOrderTotal(o);
              const customerName = o.customer?.name || 'Cliente';
              message += `° ${customerName} $${formatMoney(amount)}\n`;
            });
          }

          const transferOrders = driverOrders.filter(o => {
            const method = o.payment?.method;
            if (method === 'transfer') return true;
            if (method === 'mixed' && (o.payment?.transferAmount || 0) > 0) return true;
            return false;
          });

          if (transferOrders.length > 0) {
            message += `\n<b>Transferencias</b>\n`;
            transferOrders.forEach(o => {
              const amount = o.payment?.method === 'mixed' ? (o.payment?.transferAmount || 0) : (o.total || 0);
              const customerName = o.customer?.name || 'Cliente';
              message += `° ${customerName} $${formatMoney(amount)}\n`;
            });
          }

          const trimmedMessage = message.trim();

          // 1. Enviar al repartidor por Telegram si tiene cuenta vinculada
          if (telegramChatId) {
            try {
              await telegramServices.sendDeliveryTelegramMessage(telegramChatId, trimmedMessage);
              console.log(`✅ [Delivery Cierre] Mensaje de cierre enviado a repartidor ${driverName} (chatId: ${telegramChatId})`);
              sentCount++;
            } catch (driverSendErr) {
              console.error(`❌ [Delivery Cierre] Error enviando al bot de delivery para ${driverName}:`, driverSendErr);
            }
          } else {
            console.warn(`⚠️ [Delivery Cierre] Repartidor ${driverName} (${driverId}) no tiene telegramChatId vinculado.`);
          }

          // 2. Enviar a los chats vinculados de la tienda si tiene habilitado el cierre diario por Telegram
          if (shouldNotifyStore && storeChatIds.size > 0) {
            for (const chatId of Array.from(storeChatIds)) {
              try {
                await telegramServices.sendStoreTelegramMessage(chatId, trimmedMessage);
                console.log(`✅ [Delivery Cierre] Cierre de ${driverName} enviado a tienda "${businessName}" (chatId: ${chatId})`);
                storeSentCount++;
              } catch (storeSendErr) {
                console.error(`❌ [Delivery Cierre] Error enviando cierre de ${driverName} a tienda "${businessName}" (chatId: ${chatId}):`, storeSendErr);
              }
            }
          }

          // 3. Enviar también al bot de Administrador por cada delivery
          try {
            await telegramServices.sendAdminTelegramMessage(trimmedMessage);
            console.log(`✅ [Delivery Cierre] Copia de cierre de repartidor ${driverName} enviada al Admin Bot.`);
          } catch (adminSendErr) {
            console.error(`❌ [Delivery Cierre] Error enviando reporte de ${driverName} al bot de Administrador:`, adminSendErr);
          }
        } catch (driverErr) {
          console.error(`❌ [Delivery Cierre] Error procesando reporte para repartidor ${driverId}:`, driverErr);
        }
      }

      // Actualizar registro a completado
      await closureDocRef.update({
        status: 'completed',
        ordersCount: todayOrders.length,
        driversNotified: sentCount,
        storeNotified: storeSentCount,
        processedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      console.log(`✅ [Delivery Cierre] Tienda "${businessName}" procesada exitosamente. Repartidores notificados: ${sentCount}, chats tienda notificados: ${storeSentCount}`);
    }
  } catch (error) {
    console.error('❌ [Delivery Cierre] Error general en sendDailyDeliveryClosureReports:', error);
  }
});

/**
 * Cloud Function: Despertar dispositivos Android por FCM de alta prioridad
 * cuando se envía un trabajo de impresión desde la Web o se reintenta uno en estado 'pending'.
 */
exports.onPrintJobWritten = onDocumentWritten("printJobs/{jobId}", async (event) => {
  const afterSnap = event.data?.after;
  if (!afterSnap || !afterSnap.exists) return;

  const beforeData = event.data?.before?.exists ? event.data.before.data() : null;
  const afterData = afterSnap.data() || {};

  // Solo despertar al dispositivo cuando el trabajo entra en estado 'pending'
  if (afterData.status !== 'pending') return;
  if (beforeData && beforeData.status === 'pending' && beforeData.retriedAt === afterData.retriedAt) return;

  const businessId = afterData.businessId || afterData.order?.businessId;
  if (!businessId) return;

  const jobId = event.params.jobId;
  const orderId = afterData.order?.id || '';

  const dataPayload = {
    type: 'print_job',
    businessId: String(businessId),
    jobId: String(jobId),
    orderId: String(orderId)
  };

  const androidConfig = {
    priority: 'high',
    ttl: 300 * 1000
  };

  const messaging = admin.messaging();
  let deliveredDirectly = false;

  try {
    const bizDoc = await admin.firestore().collection('businesses').doc(businessId).get();
    if (bizDoc.exists) {
      const bizData = bizDoc.data() || {};
      const rawTokens = Array.isArray(bizData.fcmTokens)
        ? bizData.fcmTokens.filter(t => typeof t === 'string' && t.trim().length > 0).map(t => t.trim())
        : [];
      const tokens = [...new Set(rawTokens)];

      if (tokens.length > 0) {
        const multiRes = await messaging.sendEachForMulticast({
          tokens,
          data: dataPayload,
          android: androidConfig
        });
        if (multiRes.successCount > 0) {
          deliveredDirectly = true;
        }
        console.log(`🖨️ [FCM Print] Señal de impresión enviada a ${tokens.length} dispositivos para trabajo ${jobId} (éxitos: ${multiRes.successCount})`);
      }
    }
  } catch (err) {
    console.warn(`⚠️ [FCM Print] Error enviando a tokens directos para negocio ${businessId}:`, err.message);
  }

  if (!deliveredDirectly) {
    const topic = `store_${String(businessId).trim().replace(/[^a-zA-Z0-9-_.~%]/g, '_')}`;
    try {
      await messaging.send({
        topic,
        data: dataPayload,
        android: androidConfig
      });
      console.log(`🖨️ [FCM Print] Señal de impresión enviada a topic ${topic} para trabajo ${jobId}`);
    } catch (err) {
      console.warn(`⚠️ [FCM Print] Error enviando a topic ${topic}:`, err.message);
    }
  }
});

