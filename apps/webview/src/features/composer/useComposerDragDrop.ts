import { useChatReferences } from '../../app/ChatReferences.js'
import { isReferenceDrag, referenceDrop } from './reference-drop.js'
import { useEffect, useRef, useState, type DragEvent } from 'react'

type DropState = 'ready' | 'shift' | 'reference' | 'blocked' | undefined

/**
 * Attachment drag & drop: the window-level readiness listeners (a drag may
 * start anywhere) and the form-level enter/over/leave/drop handlers. The
 * overlay state is `blocked` when the composer or its attachments are
 * disabled, `ready` while files hover, and cleared once the drag ends.
 */
export function useComposerDragDrop(props: {
  readonly allowReferences: boolean
  readonly disabled: boolean
  readonly attachmentsDisabled: boolean
  readonly ingestFiles: (files: readonly File[] | FileList) => void
}): {
  readonly referenceError: boolean
  readonly clearReferenceError: () => void
  readonly dragging: boolean
  readonly dropState: DropState
  readonly onDragEnter: (event: DragEvent<HTMLFormElement>) => void
  readonly onDragOver: (event: DragEvent<HTMLFormElement>) => void
  readonly onDragLeave: () => void
  readonly onDrop: (event: DragEvent<HTMLFormElement>) => void
} {
  const { disabled, attachmentsDisabled, ingestFiles } = props
  const controls = useChatReferences()
  const referencesEnabled = props.allowReferences && controls.dragDrop && controls.drop !== undefined
  const [referenceError, setReferenceError] = useState(false)
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const [dropState, setDropState] = useState<DropState>(undefined)
  useEffect(() => {
    const hasFiles = (event: globalThis.DragEvent): boolean =>
      !!event.dataTransfer &&
      (isReferenceDrag(event.dataTransfer, event.shiftKey) ||
        Array.from(event.dataTransfer.types).includes('Files'))
    const onDragOver = (event: globalThis.DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer && isReferenceDrag(event.dataTransfer, event.shiftKey)) {
        // Shift normally requests a move. Explorer offers copyMove, and
        // accepting a reference must never signal a move to the source.
        event.dataTransfer.dropEffect = referencesEnabled && !disabled ? 'copy' : 'none'
        setDropState(!referencesEnabled ? undefined : disabled ? 'blocked' : 'reference')
      } else if (event.dataTransfer) {
        const blocked = disabled || attachmentsDisabled
        event.dataTransfer.dropEffect = !blocked && event.shiftKey ? 'copy' : 'none'
        setDropState(blocked ? 'blocked' : event.shiftKey ? 'ready' : 'shift')
        // VS Code's window-level preload forwards file dragovers to the
        // workbench, which otherwise removes the iframe from hit testing.
        if (event.type === 'dragover') event.stopPropagation()
      }
    }
    const onDragLeave = (event: globalThis.DragEvent): void => {
      if (event.relatedTarget === null) {
        setDropState(undefined)
        dragDepth.current = 0
        setDragging(false)
      }
    }
    const onDrop = (event: globalThis.DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      setDropState(undefined)
      dragDepth.current = 0
      setDragging(false)
    }
    window.addEventListener('dragenter', onDragOver, true)
    document.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragOver, true)
      document.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [attachmentsDisabled, disabled, referencesEnabled])
  const onDragEnter = (event: DragEvent<HTMLFormElement>): void => {
    const reference = isReferenceDrag(event.dataTransfer, event.shiftKey)
    if (!reference && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    if (reference && !referencesEnabled) {
      setDropState(undefined)
      return
    }
    if (disabled || (!reference && attachmentsDisabled)) {
      setDropState('blocked')
      return
    }
    dragDepth.current += 1
    setDragging(true)
    setDropState(reference ? 'reference' : event.shiftKey ? 'ready' : 'shift')
  }
  const onDragOver = (event: DragEvent<HTMLFormElement>): void => {
    const reference = isReferenceDrag(event.dataTransfer, event.shiftKey)
    if (!reference && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    if (disabled || (!reference && attachmentsDisabled)) setDropState('blocked')
  }
  const onDragLeave = (): void => {
    if (dragDepth.current === 0) {
      setDropState(undefined)
      return
    }
    dragDepth.current -= 1
    if (dragDepth.current === 0) {
      setDragging(false)
      setDropState(undefined)
    }
  }
  const onDrop = (event: DragEvent<HTMLFormElement>): void => {
    const reference = isReferenceDrag(event.dataTransfer, event.shiftKey)
    if (!reference && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    if (reference && !referencesEnabled) {
      setDropState(undefined)
      return
    }
    if (disabled || (!reference && attachmentsDisabled)) {
      setDropState(undefined)
      return
    }
    setDropState(undefined)
    if (!reference && !event.shiftKey) return
    setReferenceError(false)
    if (reference) {
      const payload = referenceDrop(event.dataTransfer)
      if (!payload) {
        setReferenceError(true)
        return
      }
      void controls.drop?.(payload).catch(() => setReferenceError(true))
      return
    }
    ingestFiles(event.dataTransfer.files)
  }
  return {
    referenceError,
    clearReferenceError: () => setReferenceError(false),
    dragging,
    dropState,
    onDragEnter,
    onDragOver,
    onDragLeave,
    onDrop,
  }
}
