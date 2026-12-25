'use client';

import React, { useEffect, useMemo, useState } from 'react';
import type { Product, ProductVariant } from '@/types';
import { getManualOrderStorePrice } from '@/lib/price-utils';
import { formatComboVariantSelection } from '@/lib/combo-utils';
import { resolveItemIngredients } from '@/lib/stock-utils';
import type { WhatsAppPreorderDraftItem } from '@/components/LiveCheckoutsPanel';

export function ChatComboBuilderModal({
    product,
    onClose,
    onConfirm,
}: {
    product: Product | null;
    onClose: () => void;
    onConfirm: (item: WhatsAppPreorderDraftItem) => void;
}) {
    const [selectedVariant, setSelectedVariant] = useState<ProductVariant | null>(null);
    const [comboSelection, setComboSelection] = useState<Record<string, number>>({});
    const [selectedOptions, setSelectedOptions] = useState<Record<string, { name: string; price: number }[]>>({});
    const [quantity, setQuantity] = useState(1);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);

    const isCombo = Boolean(product?.isCombo);
    const availableVariants = useMemo(
        () => (product?.variants || []).filter((v) => v.isAvailable !== false),
        [product]
    );
    const hasVariants = !isCombo && availableVariants.length > 0;
    const optionGroups = useMemo(
        () => (Array.isArray(product?.optionGroups) ? product!.optionGroups : []),
        [product]
    );

    useEffect(() => {
        if (!product) return;
        setSelectedVariant(null);
        setComboSelection({});
        setSelectedOptions({});
        setQuantity(1);
        setErrorMsg(null);
    }, [product]);

    const minCombo = Math.max(1, product?.minComboItems || 1);
    const totalComboSelected = Object.values(comboSelection).reduce((sum, q) => sum + (q || 0), 0);
    const isComboComplete = !isCombo || totalComboSelected >= minCombo;

    const unitBasePrice = useMemo(() => {
        if (!product) return 0;
        if (isCombo) {
            return Object.entries(comboSelection).reduce((acc, [variantName, qty]) => {
                if (!qty || qty <= 0) return acc;
                const variant = availableVariants.find((v) => v.name === variantName);
                if (!variant) return acc;
                return acc + getManualOrderStorePrice(variant) * qty;
            }, 0);
        }
        if (selectedVariant) {
            return getManualOrderStorePrice(selectedVariant);
        }
        return getManualOrderStorePrice(product);
    }, [product, isCombo, comboSelection, availableVariants, selectedVariant]);

    const optionsExtraPrice = useMemo(() => {
        return Object.values(selectedOptions).reduce(
            (sum, groupOpts) => sum + groupOpts.reduce((gSum, opt) => gSum + (opt.price || 0), 0),
            0
        );
    }, [selectedOptions]);

    const unitPrice = unitBasePrice + optionsExtraPrice;
    const totalPrice = unitPrice * (isCombo ? 1 : quantity);

    if (!product) return null;

    const handleToggleOption = (
        groupId: string,
        opt: { name: string; price?: number },
        maxSelections?: number
    ) => {
        setErrorMsg(null);
        const optPrice = Number(opt.price || 0);
        setSelectedOptions((prev) => {
            const current = prev[groupId] || [];
            const exists = current.some((o) => o.name === opt.name);
            if (exists) {
                return { ...prev, [groupId]: current.filter((o) => o.name !== opt.name) };
            }
            if (maxSelections === 1) {
                return { ...prev, [groupId]: [{ name: opt.name, price: optPrice }] };
            }
            if (maxSelections && current.length >= maxSelections) {
                return prev;
            }
            return { ...prev, [groupId]: [...current, { name: opt.name, price: optPrice }] };
        });
    };

    const handleConfirm = () => {
        if (hasVariants && !selectedVariant) {
            setErrorMsg('Por favor selecciona una opción');
            return;
        }
        if (isCombo && !isComboComplete) {
            setErrorMsg(`Completa tu combo (${totalComboSelected}/${minCombo} seleccionados)`);
            return;
        }
        for (const group of optionGroups) {
            const picked = selectedOptions[group.id] || [];
            const minReq = group.minSelect || 0;
            if (picked.length < minReq) {
                setErrorMsg(`Selecciona al menos ${minReq} opción(es) en "${group.name}"`);
                return;
            }
        }

        const optionsList: string[] = [];
        optionGroups.forEach((group) => {
            const selections = selectedOptions[group.id] || [];
            if (selections.length > 0) {
                const str = selections
                    .map((s) => (s.price > 0 ? `${s.name} (+$${s.price.toFixed(2)})` : s.name))
                    .join(', ');
                optionsList.push(`${group.name}: ${str}`);
            }
        });
        const optionsStr = optionsList.join(' | ');

        let finalVariantName = '';
        if (isCombo) {
            const selectedVariantsStr = formatComboVariantSelection(
                comboSelection,
                product.variants,
                product.countComboUnits
            );
            const comboBase = `Combo: ${selectedVariantsStr}`;
            finalVariantName = optionsStr ? `${comboBase} (${optionsStr})` : comboBase;
        } else if (selectedVariant) {
            finalVariantName = optionsStr
                ? `${selectedVariant.name} (${optionsStr})`
                : selectedVariant.name;
        } else {
            finalVariantName = optionsStr;
        }

        const resolvedIngredients = resolveItemIngredients(
            {
                ...product,
                ingredients: undefined,
                variant: finalVariantName,
                isCombo: isCombo,
                comboSelection: isCombo ? comboSelection : undefined,
            },
            product
        );

        const fullName = finalVariantName ? `${product.name} - ${finalVariantName}` : product.name;

        onConfirm({
            productId: product.id,
            name: fullName,
            productName: product.name,
            variant: finalVariantName || undefined,
            variantName: finalVariantName || undefined,
            price: unitPrice,
            quantity: isCombo ? 1 : quantity,
            image: selectedVariant?.image || product.image,
            basePrice: unitPrice,
            commission: 0,
            commissionType: 'no_commission',
            storeReceives: unitPrice,
            ingredients: resolvedIngredients || [],
            isCombo: isCombo || undefined,
            comboSelection: isCombo ? comboSelection : undefined,
        });
        onClose();
    };

    const canSubmit = (!hasVariants || Boolean(selectedVariant)) && isComboComplete;

    return (
        <div
            className="fixed inset-0 z-[120] bg-black/50 flex items-center justify-center p-4"
            onClick={(e) => {
                e.stopPropagation();
                onClose();
            }}
        >
            <div
                className="bg-white rounded-xl max-w-md w-full max-h-[88vh] flex flex-col shadow-2xl border border-gray-100 overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="px-5 py-4 border-b border-gray-100 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                        <h3 className="text-base font-bold text-gray-900 truncate">Personalizar producto</h3>
                        <p className="text-xs font-semibold text-gray-500 truncate mt-0.5">{product.name}</p>
                    </div>
                    {isCombo ? (
                        <span
                            className={`shrink-0 text-[11px] font-bold px-2 py-0.5 rounded-full ${
                                isComboComplete ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
                            }`}
                        >
                            {totalComboSelected} / mín. {minCombo}
                        </span>
                    ) : (
                        <button
                            type="button"
                            onClick={onClose}
                            className="text-gray-400 hover:text-gray-600 p-1 rounded cursor-pointer"
                        >
                            <i className="bi bi-x-lg text-sm"></i>
                        </button>
                    )}
                </div>

                <div className="p-4 overflow-y-auto space-y-4 flex-1">
                    {/* 1. SECCIÓN DE COMBO */}
                    {isCombo && (
                        <div>
                            <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-2.5">
                                Arma tu combo
                            </h4>
                            <div className="space-y-2.5">
                                {availableVariants.map((variant) => {
                                    const qty = comboSelection[variant.name] || 0;
                                    return (
                                        <div
                                            key={variant.id || variant.name}
                                            className="flex items-center justify-between p-3 border rounded-lg bg-gray-50 border-gray-200"
                                        >
                                            <div className="flex-1 min-w-0 pr-2">
                                                <span className="font-semibold text-sm text-gray-800 block truncate">
                                                    {variant.name}
                                                </span>
                                                {variant.description && (
                                                    <p className="text-xs text-gray-500 line-clamp-1 mt-0.5">
                                                        {variant.description}
                                                    </p>
                                                )}
                                                <span className="text-xs font-bold text-blue-600 mt-0.5 block">
                                                    ${getManualOrderStorePrice(variant).toFixed(2)}
                                                </span>
                                            </div>
                                            <div className="flex items-center gap-2 shrink-0">
                                                <button
                                                    type="button"
                                                    style={{ minHeight: 0, minWidth: 0 }}
                                                    onClick={() => {
                                                        setErrorMsg(null);
                                                        setComboSelection((prev) => ({
                                                            ...prev,
                                                            [variant.name]: Math.max(0, qty - 1),
                                                        }));
                                                    }}
                                                    className="w-8 h-8 flex items-center justify-center bg-white border border-gray-300 rounded text-gray-600 hover:bg-gray-100 font-bold cursor-pointer"
                                                >
                                                    <i className="bi bi-dash"></i>
                                                </button>
                                                <span className="text-sm font-bold w-4 text-center">{qty}</span>
                                                <button
                                                    type="button"
                                                    style={{ minHeight: 0, minWidth: 0 }}
                                                    onClick={() => {
                                                        setErrorMsg(null);
                                                        setComboSelection((prev) => ({
                                                            ...prev,
                                                            [variant.name]: qty + 1,
                                                        }));
                                                    }}
                                                    className="w-8 h-8 flex items-center justify-center bg-white border border-gray-300 rounded text-gray-600 hover:bg-gray-100 font-bold cursor-pointer"
                                                >
                                                    <i className="bi bi-plus"></i>
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* 2. SECCIÓN DE VARIANTES (Solo si no es combo) */}
                    {hasVariants && (
                        <div>
                            <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
                                Selecciona una opción
                            </h4>
                            <div className="space-y-2">
                                {availableVariants.map((variant) => {
                                    const isSelected = selectedVariant?.name === variant.name;
                                    return (
                                        <button
                                            key={variant.id || variant.name}
                                            type="button"
                                            onClick={() => {
                                                setErrorMsg(null);
                                                setSelectedVariant(variant);
                                            }}
                                            className={`w-full text-left p-3 rounded-lg border-2 transition-all flex items-center justify-between gap-2 cursor-pointer ${
                                                isSelected
                                                    ? 'border-blue-500 bg-blue-50 text-blue-900'
                                                    : 'border-gray-200 hover:border-gray-300 bg-white text-gray-800'
                                            }`}
                                        >
                                            <div className="min-w-0 flex-1">
                                                <span className="font-semibold text-sm block truncate">
                                                    {variant.name}
                                                </span>
                                                {variant.description && (
                                                    <p className="text-xs text-gray-500 line-clamp-1 mt-0.5">
                                                        {variant.description}
                                                    </p>
                                                )}
                                            </div>
                                            <span className="shrink-0 text-sm font-bold text-blue-600">
                                                ${getManualOrderStorePrice(variant).toFixed(2)}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* 3. SECCIÓN DE MODIFICADORES / OPTION GROUPS */}
                    {optionGroups.map((group) => {
                        const groupSelections = selectedOptions[group.id] || [];
                        return (
                            <div key={group.id}>
                                <div className="flex items-center justify-between mb-2">
                                    <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider">
                                        {group.name}
                                    </h4>
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">
                                        {(group.minSelect || 0) > 0 ? 'Obligatorio' : 'Opcional'}
                                        {group.maxSelect ? ` · Máx ${group.maxSelect}` : ''}
                                    </span>
                                </div>
                                <div className="space-y-1.5">
                                    {(group.options || [])
                                        .filter((o) => o.isAvailable !== false)
                                        .map((opt) => {
                                            const isPicked = groupSelections.some((s) => s.name === opt.name);
                                            return (
                                                <button
                                                    key={opt.name}
                                                    type="button"
                                                    onClick={() =>
                                                        handleToggleOption(group.id, opt, group.maxSelect)
                                                    }
                                                    className={`w-full text-left px-3 py-2 rounded-lg border transition-all flex items-center justify-between gap-2 text-xs cursor-pointer ${
                                                        isPicked
                                                            ? 'border-blue-500 bg-blue-50 text-blue-900 font-bold'
                                                            : 'border-gray-200 hover:border-gray-300 bg-white text-gray-700 font-medium'
                                                    }`}
                                                >
                                                    <span className="truncate">{opt.name}</span>
                                                    {Number(opt.price || 0) > 0 && (
                                                        <span className="shrink-0 font-bold text-emerald-700">
                                                            +${Number(opt.price).toFixed(2)}
                                                        </span>
                                                    )}
                                                </button>
                                            );
                                        })}
                                </div>
                            </div>
                        );
                    })}

                    {/* 4. SELECTOR DE CANTIDAD (Solo si no es combo) */}
                    {!isCombo && (
                        <div className="flex items-center justify-between pt-2 border-t border-gray-100">
                            <span className="text-xs font-bold text-gray-700 uppercase tracking-wider">
                                Cantidad
                            </span>
                            <div className="flex items-center gap-3">
                                <button
                                    type="button"
                                    style={{ minHeight: 0, minWidth: 0 }}
                                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                                    className="w-8 h-8 flex items-center justify-center bg-white border border-gray-300 rounded text-gray-600 hover:bg-gray-100 font-bold cursor-pointer"
                                >
                                    <i className="bi bi-dash"></i>
                                </button>
                                <span className="text-sm font-bold w-6 text-center">{quantity}</span>
                                <button
                                    type="button"
                                    style={{ minHeight: 0, minWidth: 0 }}
                                    onClick={() => setQuantity((q) => q + 1)}
                                    className="w-8 h-8 flex items-center justify-center bg-white border border-gray-300 rounded text-gray-600 hover:bg-gray-100 font-bold cursor-pointer"
                                >
                                    <i className="bi bi-plus"></i>
                                </button>
                            </div>
                        </div>
                    )}

                    {errorMsg && (
                        <p className="text-xs font-semibold text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                            {errorMsg}
                        </p>
                    )}
                </div>

                <div className="px-4 py-3 border-t border-gray-100 bg-gray-50 flex items-center justify-end gap-2">
                    <button
                        type="button"
                        style={{ minHeight: 0 }}
                        onClick={onClose}
                        className="px-4 py-2 rounded-full bg-white border border-gray-300 text-xs font-bold text-gray-700 hover:bg-gray-100 cursor-pointer"
                    >
                        Cancelar
                    </button>
                    <button
                        type="button"
                        style={{ minHeight: 0 }}
                        onClick={handleConfirm}
                        className={`px-4 py-2 rounded-full text-xs font-bold text-white transition-colors cursor-pointer ${
                            canSubmit
                                ? 'bg-[#C11640] hover:bg-[#A31135]'
                                : 'bg-gray-300 text-gray-500'
                        }`}
                    >
                        Agregar · ${totalPrice.toFixed(2)}
                    </button>
                </div>
            </div>
        </div>
    );
}
