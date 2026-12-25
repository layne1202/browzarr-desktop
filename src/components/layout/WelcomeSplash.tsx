"use client";
import { getCookie, setCookie } from '@/lib/cookies';
import React, { SetStateAction, useCallback, useEffect, useState } from 'react';
import { TbExternalLink } from "react-icons/tb";
import { MainLogo } from '../elements/MainLogo';
import { Button } from '../ui';
import { useT } from '@/lib/i18n';
import './css/WelcomeSplash.css';

const WelcomeSplash = ({ ready = true }: { ready?: boolean }) => {
	const [hideSplash, setHideSplash] = useState(true)
	useEffect(()=>{
		const cookieVal = getCookie("hideSplash") as boolean | undefined
		setHideSplash(Boolean(cookieVal))
	},[])

	return (
		<div
			style={{
				opacity: ready ? 1 : 0,
				transition: 'opacity 420ms cubic-bezier(0.22, 1, 0.36, 1)',
				pointerEvents: ready ? 'auto' : 'none',
			}}
		>
			{!hideSplash && <Welcome setHideSplash={setHideSplash} />}
			{hideSplash && <MainLogo style={{maxWidth:'500px'}}/>}
		</div>
	)
}

export default WelcomeSplash

const Welcome = ({setHideSplash} : {setHideSplash: React.Dispatch<SetStateAction<boolean>>}) =>{
	const { t } = useT();
	const links = [
		{
			title: t.followDev,
			description: t.followDevDesc,
			href: "https://github.com/layne1202/pelagic",
			icon: <TbExternalLink />
		},
	];
	const finish = useCallback(
		(kind: "close" | "never")=> {
			if (kind === 'never')setCookie('hideSplash', true, 30)
			setHideSplash(true)
		}
	,[]);

	const style = {
		width:"90%",
		bottom:"10%"
	}
	return(
		<div
			className={`bz-splash`}
		> 
		<div
			className="bz-panel"
			role="dialog"
		>
			<button
			type="button"
			className="bz-x"
			onClick={()=>finish("close")}
			>
			<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
				<path
				d="M2 2l10 10M12 2L2 12"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				/>
			</svg>
			</button>

			<header className="bz-header">
				<div className="bz-stage" >
					<MainLogo style={style}/>
				</div>

				<h2 className="bz-title">
					{t.welcomeTitle}
				</h2>
				<p className="bz-tagline">
					{t.welcomeTagline}
				</p>
			</header>

			<ul className="bz-links">
			{links.map((l) => (
				<li key={l.title}>
				<a
					href={l.href}
					target={l.icon ? "_blank" : undefined}
					rel={l.icon ? "noopener noreferrer" : undefined}
				>
					<span className="bz-link-title">{l.title}{l.icon}</span>
					<span className="bz-link-desc">{l.description}</span>
				</a>
				</li>
			))}
			</ul>

			<footer className="bz-footer">
			<Button
				className='cursor-pointer'
				variant='secondary'
				onClick={()=>finish("close")}
			>
				{t.startExploring}
			</Button>
			<button
				type="button"
				className="bz-btn bz-quiet"
				onClick={()=>finish("never")}
			>
				{t.closeNever}
			</button>
			</footer>
		</div>
		</div>
	)
}