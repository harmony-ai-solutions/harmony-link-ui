import { useTranslation } from 'react-i18next';
import { PlusIcon } from '../../constants/icons.jsx';

/**
 * Quiet "+ Add appearance" affordance for an appearance-less entity.
 *
 * Mode contract §2 pins the behaviour:
 *
 *   - it ROUTES to appearance management and is a plain navigation affordance
 *     with no side effects — it never auto-creates, auto-imports or auto-binds
 *     an appearance, and never opens a wizard that binds one implicitly;
 *   - it is not a stage placeholder: showing it instantiates nothing;
 *   - it is what an appearance-LESS entity gets instead of a mode switcher.
 *
 * The destination UI is Phase 4-2's; `onNavigate` is the seam for it, and the
 * default implementation can point anywhere that manages appearances without
 * changing this contract.
 *
 * @param {Object} props
 * @param {string} props.entityId
 * @param {() => void} [props.onNavigate] - opens the appearance/library management surface.
 * @param {string} [props.className]
 */
const AddAppearanceAffordance = ({ entityId, onNavigate, className = '' }) => {
    const { t } = useTranslation();
    if (!entityId) return null;
    return (
        <button
            type="button"
            className={`avatar-add-appearance ${className}`.trim()}
            data-avatar-add-appearance={entityId}
            onClick={() => onNavigate?.()}
        >
            <PlusIcon className="w-3.5 h-3.5" />
            <span>{t('avatar:empty.addAppearance')}</span>
        </button>
    );
};

export default AddAppearanceAffordance;
